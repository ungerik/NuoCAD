// solid.move (upstream solidcraft b01cd9515700, crates/engine/src/cmd/features.rs move_bodies, crates/doc/src/eval.rs Move):
// whole bodies moved, turned or copied. A moved body keeps its name, its maker and its faces' names, so a step after the
// move finds a face by the step that made it, where the move put it; a copy is a body of its own step.

import { describe, expect, it } from "vitest";
import { parseLog, serializeLog } from "../src/log/file.js";
import { rotationMat } from "../src/geom/placement.js";
import type { Vec3 } from "../src/kernel/types.js";
import { loadableCommands, loadedParamsError, PilotCadOps, type MoveParams, type OpResult } from "../src/ops/cadops.js";
import { box, expectClose, kernel, meta, must, refused, solver } from "./support.js";

const fresh = () => new PilotCadOps(kernel, solver);
const move = (ops: PilotCadOps, params: MoveParams, intent = "move it") => ops.solid.move(params, meta(ops, intent));
const measures = (ops: PilotCadOps, name: string) => ops.getState().bodies.find((b) => b.name === name)!.measures;
const names = (ops: PilotCadOps) => ops.getState().bodies.map((b) => b.name);
const stepOf = (ops: PilotCadOps, id: string) => ops.getState().steps.find((s) => s.stepId === id)!;
const faceOf = (ops: PilotCadOps, step: string, role: string) => stepOf(ops, step).topology!.faces.find((f) => f.role === role)!;
const opEntry = (ops: PilotCadOps, id: string) => ops.entries().map((r) => r.entry).find((e) => e.kind === "op" && e.stepId === id)!;

function expectBox(ops: PilotCadOps, name: string, min: Vec3, max: Vec3): void {
  const m = measures(ops, name);
  expectClose(m.bbox.min, min, 1e-6);
  expectClose(m.bbox.max, max, 1e-6);
}

/** A cold replay of the log as a file would hold it, which must build what the live design holds. */
function expectReopens(ops: PilotCadOps): PilotCadOps {
  const parsed = parseLog(serializeLog(ops.entries(), "2026-12-22T00:00:00.000Z"), loadableCommands(), loadedParamsError);
  if (!parsed.ok) throw new Error(parsed.error.what);
  const cold = PilotCadOps.fromEntries(kernel, solver, parsed.log.entries.map((r) => r.entry));
  expect(cold.getState().steps.map((s) => [s.stepId, s.status])).toEqual(ops.getState().steps.map((s) => [s.stepId, s.status]));
  expect(cold.getState().bodies).toEqual(ops.getState().bodies);
  return cold;
}

/** A square boss of 4 mm about `at` (a point of the face, in its component) drawn on a face and joined to its body: a step
 *  that must find the face, and where it is now, to build. */
function bossOn(ops: PilotCadOps, face: { step: string; role: string }, name: string, at: Vec3, height = 5): OpResult {
  must(ops.sketch.create({ plane: { face } }, meta(ops, "a sketch on the face")));
  const { origin, xDir, normal } = ops.sketches().at(-1)!.frame;
  const yDir: Vec3 = [normal[1] * xDir[2] - normal[2] * xDir[1], normal[2] * xDir[0] - normal[0] * xDir[2], normal[0] * xDir[1] - normal[1] * xDir[0]];
  const along = (d: Vec3) => d.reduce((sum, v, i) => sum + v * (at[i]! - origin[i]!), 0);
  expect(Math.abs(along(normal))).toBeLessThan(1e-6);
  const [u, v] = [along(xDir), along(yDir)];
  must(ops.sketch.rectangleTwoPoint({ p0: [u - 2, v - 2], p1: [u + 2, v + 2] }, meta(ops, "a boss")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  return must(ops.solid.extrude({ distance: height, operation: "join", targets: [name] }, meta(ops, "raise it")));
}

describe("solid.move in place", () => {
  it("moves a body along the world's axes: the body keeps its name, its maker and its faces' names", () => {
    const ops = fresh();
    const { extrude } = box(ops);
    const before = extrude.faces;
    const r = must(move(ops, { bodies: ["Box"], translate: [10, -5, 2.5] }));
    expect(r.changed_bodies).toEqual(["Box"]);
    expect(r.created_bodies).toEqual([]);
    expect(names(ops)).toEqual(["Box"]);
    expectBox(ops, "Box", [10, -5, 2.5], [50, 25, 22.5]);
    expect(r.faces).toEqual(before);
    expect(opEntry(ops, r.feature)).toMatchObject({ params: { bodies: ["Box"], translate: [10, -5, 2.5] }, decided: { bodies: [extrude.feature] } });
    expectReopens(ops);
  });

  it("turns before it translates, by default about the Z axis through the origin, a quarter turn exactly", () => {
    const ops = fresh();
    box(ops);
    must(move(ops, { bodies: ["Box"], angle: 90 }));
    // (x, y) → (−y, x), with no rounding: faces stay square to the axes.
    expect(measures(ops, "Box").bbox.min[0]).toBeCloseTo(-30, 9);
    expectBox(ops, "Box", [-30, 0, 0], [0, 40, 20]);
    must(move(ops, { bodies: ["Box"], axis: [1, 0, 0], origin: [0, 0, 10], angle: 180, translate: [100, 0, 0] }));
    expectBox(ops, "Box", [70, -40, 0], [100, 0, 20]);
    must(move(ops, { bodies: ["Box"], axis: [1, 1, 0], angle: 60 }));
    expect(measures(ops, "Box").volume_mm3).toBeCloseTo(24000, 4);
    expectReopens(ops);
  });

  it("applies a rigid matrix, flat or as rows, and refuses one that scales, shears or mirrors", () => {
    const ops = fresh();
    box(ops);
    must(move(ops, { bodies: ["Box"], matrix: [0, -1, 0, 5, 1, 0, 0, 0, 0, 0, 1, 0] }));
    expectBox(ops, "Box", [-25, 0, 0], [5, 40, 20]);
    must(move(ops, { bodies: ["Box"], matrix: [[1, 0, 0, -5], [0, 1, 0, 0], [0, 0, 1, 0]] }));
    expectBox(ops, "Box", [-30, 0, 0], [0, 40, 20]);
    for (const matrix of [[2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0], [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0], [1, 1, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]]) {
      expect(refused(move(ops, { bodies: ["Box"], matrix }), "BadParams").what).toMatch(/matrix.*rigid/);
    }
    // Rounded to six digits, as a matrix read from a file is: within the default tolerance or the one given.
    const turned = rotationMat([0, 0, 1], 1)!.map((v) => Math.round(v * 1e4) / 1e4);
    refused(move(ops, { bodies: ["Box"], matrix: turned }), "BadParams");
    must(move(ops, { bodies: ["Box"], matrix: turned, tolerance: 1e-3 }));
    expect(measures(ops, "Box").volume_mm3).toBeCloseTo(24000, 4);
  });

  // Upstream's `about` takes a cone's or a torus's axis as it does a cylinder's.
  it("turns about a torus's or a cone's axis", () => {
    const ops = new PilotCadOps(kernel, solver);
    const run = (id: string, params: Record<string, unknown>) => must(ops.execute(id, params, meta(ops, id))).feature;
    const roles = (step: string) => ops.getState().steps.find((s) => s.stepId === step)!.topology!;
    const ring = run("solid.torus", { center: [0, 60, 0], major: 10, minor: 2, name: "Ring" });
    const pin = run("solid.cylinder", { base: [80, 0, 0], radius: 3, height: 10, name: "Pin", operation: "new" });
    const rim = roles(pin).edges.find((e) => e.midpoint[2] > 9.9)!.role;
    const bevel = run("solid.chamfer", { edges: [{ step: pin, role: rim }], distance: 1 });
    run("solid.box", { corner: [40, 0, 0], length: 10, width: 10, height: 10, name: "Cube", operation: "new" });
    const at = () => ops.getState().bodies.find((b) => b.name === "Cube")!.measures.bbox.min;
    must(move(ops, { bodies: ["Cube"], about: { face: { step: ring, role: roles(ring).faces[0]!.role } }, axis: [0, 0, 1], angle: 180 }));
    expectClose(at(), [-50, 110, 0]);
    const cone = roles(bevel).faces.find((f) => f.center[2] > 9.1 && f.center[2] < 9.9)!.role;
    must(move(ops, { bodies: ["Cube"], about: { face: { step: bevel, role: cone } }, axis: [0, 0, 1], angle: 180 }));
    expectClose(at(), [200, -120, 0]);
  });

  it("turns about a straight edge, a circular edge or a cylindrical face, the way round `axis` says", () => {
    const ops = fresh();
    const { extrude } = box(ops);
    const vertical = extrude.edges!.filter((e) => /^side:.*\|side:/.test(e.role)).find((e) => {
      const m = stepOf(ops, extrude.feature).topology!.edges.find((x) => x.role === e.role)!.midpoint;
      return Math.abs(m[0] - 40) < 1e-6 && Math.abs(m[1]) < 1e-6;
    })!;
    const r = must(move(ops, { bodies: ["Box"], about: { edge: { step: extrude.feature, index: vertical.index } }, axis: [0, 0, 1], angle: 90 }));
    // About the vertical edge at (40, 0): x runs to y, y to −x.
    expectBox(ops, "Box", [10, -40, 0], [40, 0, 20]);
    // Picked by index, recorded by role.
    expect(opEntry(ops, r.feature)).toMatchObject({ params: { about: { edge: { step: extrude.feature, role: vertical.role } } } });
    must(ops.undo(meta(ops, "back")));
    must(move(ops, { bodies: ["Box"], about: { edge: { step: extrude.feature, role: vertical.role } }, axis: [0, 0, -1], angle: 90 }));
    expectBox(ops, "Box", [40, 0, 0], [70, 40, 20]);
    must(ops.undo(meta(ops, "back")));
    // A pin at (100, 0): its wall's axis and its rim's centre are the same line.
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a pin's sketch")));
    must(ops.execute("sketch.circle.center", { center: [100, 0], diameter: 10 }, meta(ops, "a pin")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const pin = must(ops.solid.extrude({ distance: 5, name: "Pin" }, meta(ops, "a pin")));
    const wall = pin.faces!.find((f) => f.role.startsWith("side:"))!.role;
    const rim = pin.edges!.find((e) => e.role.includes("top"))!.role;
    for (const about of [{ face: { step: pin.feature, role: wall } }, { edge: { step: pin.feature, role: rim } }]) {
      must(move(ops, { bodies: ["Box"], about, axis: [0, 0, 1], angle: 180 }));
      expectBox(ops, "Box", [160, -30, 0], [200, 0, 20]);
      must(ops.undo(meta(ops, "back")));
    }
    expect(refused(move(ops, { bodies: ["Box"], about: { face: { step: pin.feature, role: "top" } }, axis: [0, 0, 1], angle: 90 }), "BadParams").what).toMatch(/not a cylinder/);
  });

  it("reads expressions in translate, origin and angle, and follows the parameter they name", () => {
    const ops = fresh();
    box(ops);
    must(ops.execute("parameters.add", { name: "gap", expression: "10 mm" }, meta(ops, "a gap")));
    const r = must(move(ops, { bodies: ["Box"], translate: ["gap", 0, "gap / 2"], origin: ["gap", 0, 0], angle: "45 deg * 2" }));
    expectBox(ops, "Box", [-10, -10, 5], [20, 30, 25]);
    expect(opEntry(ops, r.feature)).toMatchObject({ params: { translate: ["gap", 0, "gap / 2"], angle: "45 deg * 2" } });
    must(ops.execute("parameters.change", { name: "gap", expression: "20 mm" }, meta(ops, "wider")));
    expectBox(ops, "Box", [10, -20, 10], [40, 20, 30]);
    must(ops.execute("parameters.rename", { name: "gap", new_name: "space" }, meta(ops, "a better name")));
    expect(stepOf(ops, r.feature).status).toBe("ok");
    expect(ops.foldedSteps().find((s) => s.stepId === r.feature)!.params["translate"]).toEqual(["space", 0, "space / 2"]);
    must(ops.amend(r.feature, { translate: ["space * 2", 0, 0] }, meta(ops, "further")));
    expectBox(ops, "Box", [30, -20, 0], [60, 20, 20]);
    expect(refused(move(ops, { bodies: ["Box"], translate: ["nothing", 0, 0] }), "BadParams").what).toMatch(/translate\/0/);
    expectReopens(ops);
  });
});

describe("what finds a moved body's faces", () => {
  it("a sketch, a fillet, a projection and a To face name them by the step that made the body, or by the move", () => {
    for (const by of ["maker", "move"] as const) {
      const ops = fresh();
      const { extrude } = box(ops);
      const m = must(move(ops, { bodies: ["Box"], axis: [1, 0, 0], angle: 90, translate: [0, 0, 50] }));
      // The box now stands on its side: its top (z 20) faces −Y at y −20.
      expectBox(ops, "Box", [0, -20, 50], [40, 0, 80]);
      const step = by === "maker" ? extrude.feature : m.feature;
      bossOn(ops, { step, role: "top" }, "Box", [20, -20, 65]);
      expectBox(ops, "Box", [0, -25, 50], [40, 0, 80]);
      const edge = extrude.edges!.find((e) => e.role.startsWith("bottom|") || e.role.endsWith("|bottom"))!.role;
      const f = must(ops.solid.fillet({ edges: [{ step, role: edge }], radius: 2 }, meta(ops, "round a bottom edge")));
      expect(f.evaluation.status).toBe("ok");
      // A new body up to the moved top.
      must(ops.sketch.create({ plane: "XZ" }, meta(ops, "a sketch")));
      must(ops.sketch.rectangleTwoPoint({ p0: [100, 0], p1: [110, 10] }, meta(ops, "a post")));
      must(ops.sketch.finish({}, meta(ops, "done")));
      const post = must(ops.solid.extrude({ to: { face: { step, role: "top" } }, name: "Post" }, meta(ops, "up to the top")));
      expect(post.evaluation.status).toBe("ok");
      const y = measures(ops, "Post").bbox;
      expectClose([y.min[1], y.max[1]], [-20, 0]);
      must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
      const vertex = stepOf(ops, step).topology!.vertices!.find((v) => v.role.includes("top"))!;
      const p = must(ops.execute("sketch.project", { refs: [{ vertex: { step, role: vertex.role } }] }, meta(ops, "a corner")));
      expect(p.evaluation.status).toBe("ok");
      const at = ops.sketches().at(-1)!.points.at(-1)!;
      const moved = stepOf(ops, m.feature).topology!.vertices!.find((v) => v.role === vertex.role)!.point;
      expectClose(at.pos, [moved[0], moved[1]]);
      must(ops.sketch.finish({}, meta(ops, "done")));
      expectReopens(ops);
    }
  });

  it("a step before the move keeps the place it had, and one after an amended move follows it", () => {
    const ops = fresh();
    const { extrude } = box(ops);
    const boss = bossOn(ops, { step: extrude.feature, role: "top" }, "Box", [20, 15, 20]);
    const m = must(move(ops, { bodies: ["Box"], translate: [0, 0, 100] }));
    expectBox(ops, "Box", [0, 0, 100], [40, 30, 125]);
    // The boss's top, by the boss step, and the extrude's own bottom, both where the move put them.
    const top = stepOf(ops, boss.feature).topology!.faces.reduce((a, b) => (a.center[2] > b.center[2] ? a : b)).role;
    const up = bossOn(ops, { step: boss.feature, role: top }, "Box", [20, 15, 125], 7);
    expectBox(ops, "Box", [0, 0, 100], [40, 30, 132]);
    must(ops.amend(m.feature, { translate: [0, 0, 10], axis: [1, 0, 0], angle: 180 }, meta(ops, "turn it over")));
    expect(stepOf(ops, up.feature).status).toBe("ok");
    expectBox(ops, "Box", [0, -30, -22], [40, 0, 10]);
    must(ops.amend(extrude.feature, { distance: 30 }, meta(ops, "a taller box")));
    expectBox(ops, "Box", [0, -30, -32], [40, 0, 10]);
    must(ops.retract(m.feature, meta(ops, "no move")));
    expect(stepOf(ops, up.feature).status).toBe("ok");
    expectBox(ops, "Box", [0, 0, 0], [40, 30, 42]);
    expectReopens(ops);
  });

  it("two moves in a row, and a rename in between, still find the face", () => {
    const ops = fresh();
    const { extrude } = box(ops);
    must(move(ops, { bodies: ["Box"], translate: [0, 0, 5] }));
    must(ops.amend(extrude.feature, { name: "Block" }, meta(ops, "a better name")));
    expect(names(ops)).toEqual(["Block"]);
    must(move(ops, { bodies: ["Block"], axis: [0, 1, 0], angle: 90 }));
    bossOn(ops, { step: extrude.feature, role: "top" }, "Block", [25, 15, -20]);
    expectBox(ops, "Block", [5, 0, -40], [30, 30, 0]);
    expectReopens(ops);
  });

  it("a sketch on a moved body's or a copy's face starts with the face's outline there, and follows an amended move", () => {
    const ops = fresh();
    const { extrude } = box(ops);
    const m = must(move(ops, { bodies: ["Box"], translate: [5, 0, 100] }));
    const copy = must(move(ops, { bodies: ["Box"], translate: [100, 0, 0], copy: true }));
    const outlined = (step: string) => {
      const made = must(ops.sketch.create({ plane: { face: { step, role: "top" } }, project_edges: true }, meta(ops, "on the top")));
      expect(made.projected).toEqual(expect.any(String));
      must(ops.sketch.finish({}, meta(ops, "done")));
      return made.feature;
    };
    /** The outline's corners in the world, as [min, max]. */
    const extent = (id: string): [Vec3, Vec3] => {
      const { origin: o, xDir: x, normal: n } = ops.sketches().find((s) => s.stepId === id)!.frame;
      const y: Vec3 = [n[1] * x[2] - n[2] * x[1], n[2] * x[0] - n[0] * x[2], n[0] * x[1] - n[1] * x[0]];
      const at = ops.sketches().find((s) => s.stepId === id)!.points.filter((p) => p.link !== undefined).map((p) => o.map((v, i) => v + x[i]! * p.pos[0] + y[i]! * p.pos[1]));
      expect(at).toHaveLength(4);
      const each = (f: (...v: number[]) => number): Vec3 => [f(...at.map((p) => p[0]!)), f(...at.map((p) => p[1]!)), f(...at.map((p) => p[2]!))];
      return [each(Math.min), each(Math.max)];
    };
    const expectExtent = (id: string, min: Vec3, max: Vec3) => {
      const [lo, hi] = extent(id);
      expectClose(lo, min, 1e-6);
      expectClose(hi, max, 1e-6);
    };
    const onMoved = outlined(extrude.feature);
    const onCopy = outlined(copy.feature);
    expectExtent(onMoved, [5, 0, 120], [45, 30, 120]);
    expectExtent(onCopy, [105, 0, 120], [145, 30, 120]);
    must(ops.amend(m.feature, { translate: [0, 0, 10], angle: 90 }, meta(ops, "turn it")));
    expectExtent(onMoved, [-30, 0, 30], [0, 40, 30]);
    expectExtent(onCopy, [70, 0, 30], [100, 40, 30]);
    expectReopens(ops);
  });

  it("several bodies move in one step, and each one's faces stay its own", () => {
    const ops = fresh();
    const a = box(ops, { name: "A" }).extrude;
    const b = box(ops, { name: "B", p0: [100, 0], p1: [120, 20], distance: 10 }).extrude;
    const m = must(move(ops, { bodies: ["A", "B"], translate: [0, 0, 10], angle: 90 }));
    expect([...m.changed_bodies].sort()).toEqual(["A", "B"]);
    expectBox(ops, "A", [-30, 0, 10], [0, 40, 30]);
    expectBox(ops, "B", [-20, 100, 10], [0, 120, 20]);
    const roles = m.faces!.map((f) => f.role);
    expect(new Set(roles).size).toBe(roles.length);
    bossOn(ops, { step: b.feature, role: "top" }, "B", [-10, 110, 20]);
    expectBox(ops, "B", [-20, 100, 10], [0, 120, 25]);
    bossOn(ops, { step: m.feature, role: `${a.feature}:top` }, "A", [-15, 20, 30]);
    expectBox(ops, "A", [-30, 0, 10], [0, 40, 35]);
    // A combine of the two after the move names each by its maker.
    const j = must(ops.solid.combine({ target: "A", tools: ["B"] }, meta(ops, "join")));
    expect(j.evaluation.status).toBe("ok");
    must(ops.amend(m.feature, { bodies: ["B"] }, meta(ops, "only B")));
    expect(stepOf(ops, m.feature).status).toBe("ok");
    expectReopens(ops);
  });
});

describe("solid.move copy", () => {
  it("leaves the body where it is and makes a new one, named after it, bound by the copying step", () => {
    const ops = fresh();
    const { extrude } = box(ops);
    const c = must(move(ops, { bodies: ["Box"], translate: [100, 0, 0], copy: true }));
    expect(c.created_bodies).toEqual(["Box (2)"]);
    expect(c.changed_bodies).toEqual([]);
    expect(c.name).toBe("Box (2)");
    expectBox(ops, "Box", [0, 0, 0], [40, 30, 20]);
    expectBox(ops, "Box (2)", [100, 0, 0], [140, 30, 20]);
    // The copy's top is the copying step's, the original's the extrude's.
    bossOn(ops, { step: c.feature, role: "top" }, "Box (2)", [120, 15, 20]);
    expectBox(ops, "Box (2)", [100, 0, 0], [140, 30, 25]);
    expectBox(ops, "Box", [0, 0, 0], [40, 30, 20]);
    // Renames of either body break nothing.
    must(ops.amend(extrude.feature, { name: "Base" }, meta(ops, "rename the source")));
    must(ops.amend(c.feature, { name: "Twin" }, meta(ops, "rename the copy")));
    expect([...names(ops)].sort()).toEqual(["Base", "Twin"]);
    expect(ops.getState().steps.every((s) => s.status === "ok")).toBe(true);
    // The copy is of the body as it stood: a later change of the source is not the copy's, an earlier one is.
    must(ops.amend(extrude.feature, { distance: 40 }, meta(ops, "taller")));
    expectBox(ops, "Twin", [100, 0, 0], [140, 30, 45]);
    expectReopens(ops);
  });

  it("joins a copy to its source with every face told apart", () => {
    const ops = fresh();
    box(ops);
    const c = must(move(ops, { bodies: ["Box"], translate: [30, 0, 10], copy: true, name: "Step" }));
    const j = must(ops.solid.combine({ target: "Box", tools: ["Step"] }, meta(ops, "join them")));
    const roles = j.faces!.map((f) => f.role);
    expect(new Set(roles).size).toBe(roles.length);
    expect(roles).toContain(`${c.feature}:top`);
    // A copy of the joined body, joined to it again: names of copied qualified faces hold the copy.
    const d = must(move(ops, { bodies: ["Box"], translate: [0, 25, 0], copy: true }));
    const k = must(ops.solid.combine({ target: "Box", tools: [d.name!] }, meta(ops, "join again")));
    const again = k.faces!.map((f) => f.role);
    expect(new Set(again).size).toBe(again.length);
    expect(again.filter((r) => /#\d/.test(r))).toEqual([]);
    expectReopens(ops);
  });

  it("copies several bodies as a step each, taken back by one undo", () => {
    const ops = fresh();
    box(ops, { name: "A" });
    box(ops, { name: "B", p0: [100, 0], p1: [120, 20] });
    const before = ops.getState().steps.length;
    const c = must(move(ops, { bodies: ["A", "B"], translate: [0, 50, 0], copy: true }));
    expect(c.features).toHaveLength(2);
    expect(c.created_bodies).toEqual(["A (2)", "B (2)"]);
    expectBox(ops, "B (2)", [100, 50, 0], [120, 70, 20]);
    // The reply reports every copy the call made, not the last one alone.
    expect(c.changed!.bodies!.map((b) => [b.name, b.change])).toEqual([["A (2)", "created"], ["B (2)", "created"]]);
    expect(c.changed!.steps).toBeUndefined();
    const again = must(move(ops, { bodies: ["A", "B"], translate: [0, 100, 0], copy: true }));
    expect(again.created_bodies).toEqual(["A (3)", "B (3)"]);
    must(ops.undo(meta(ops, "back")));
    must(ops.undo(meta(ops, "back")));
    expect(ops.getState().steps).toHaveLength(before);
    expect(names(ops)).toEqual(["A", "B"]);
    // A preview shows every copy and lands none.
    const seen = must(ops.preview((m) => ops.solid.move({ bodies: ["A", "B"], translate: [0, 50, 0], copy: true }, m)));
    expect(seen.bodies.map((b) => b.name).sort()).toEqual(["A", "A (2)", "B", "B (2)"]);
    expect(names(ops)).toEqual(["A", "B"]);
    expect(refused(move(ops, { bodies: ["A", "B"], translate: [0, 50, 0], copy: true, name: "Twin" }), "BadParams").what).toMatch(/name/);
  });

  it("carries looks and cosmetic threads: a moved body's go along, a copy starts with its source's", () => {
    const ops = fresh();
    const { extrude } = box(ops);
    must(ops.solid.hole({ position: [20, 15, 20], direction: [0, 0, -1], depth: 10, thread: "M6x1", series: "iso_metric_coarse", targets: ["Box"] } as never, meta(ops, "a tapped hole")));
    must(ops.appearance.assign({ bodies: ["Box"], appearance: "Copper" }, meta(ops, "copper")));
    must(ops.appearance.assign({ faces: [{ step: extrude.feature, role: "bottom" }], appearance: "Glass - Clear" } as never, meta(ops, "a glass bottom")));
    const c = must(move(ops, { bodies: ["Box"], translate: [100, 0, 0], copy: true }));
    must(move(ops, { bodies: ["Box"], translate: [0, 0, 50] }));
    const threads = ops.getState().threads!;
    expect(threads).toHaveLength(2);
    expect(Object.fromEntries(threads.map((t) => [t.body, [t.axis_point[0], t.hand]]))).toEqual({ Box: [20, "right"], "Box (2)": [120, "right"] });
    expect(threads.find((t) => t.body === "Box")!.axis_point[2]).toBeCloseTo(70, 6);
    expect(threads.find((t) => t.body === "Box (2)")!).toMatchObject({ step: c.feature, maker: c.feature });
    const bottom = (name: string) => ops.displayBodies().find((b) => b.name === name)!.topology!.faces.find((f) => f.role.endsWith("bottom"))!.index;
    for (const name of ["Box", "Box (2)"]) {
      const looks = ops.displayBodies().find((b) => b.name === name)!.looks!;
      expect(looks.body?.name).toBe("Copper");
      expect(looks.faces.map(([i, look]) => [i, look.name])).toEqual([[bottom(name), "Glass - Clear"]]);
    }
    expectReopens(ops);
  });
});

describe("solid.move in placed components", () => {
  /** A box in a component turned a quarter about Z and stood at (100, 0, 0). */
  function placed(): { ops: PilotCadOps; comp: string; box: OpResult } {
    const ops = fresh();
    const comp = must(ops.component.create({ name: "Part", transform: [0, -1, 0, 100, 1, 0, 0, 0, 0, 0, 1, 0] }, meta(ops, "a placed part"))).component!;
    return { ops, comp, box: box(ops).extrude };
  }

  it("takes vectors and points in the world, and by default turns about the component's own origin and Z axis", () => {
    const { ops } = placed();
    // World +X is the part's −Y.
    must(move(ops, { bodies: ["Box"], translate: [10, 0, 0] }));
    expectBox(ops, "Box", [0, -10, 0], [40, 20, 20]);
    must(ops.undo(meta(ops, "back")));
    must(move(ops, { bodies: ["Box"], angle: 90 }));
    expectBox(ops, "Box", [-30, 0, 0], [0, 40, 20]);
    must(ops.undo(meta(ops, "back")));
    // About the world's origin instead: (100, 0) goes to (0, 100), which is (100, 100) in the part.
    must(move(ops, { bodies: ["Box"], angle: 90, origin: [0, 0, 0] }));
    expectBox(ops, "Box", [70, 100, 0], [100, 140, 20]);
    must(ops.undo(meta(ops, "back")));
    must(move(ops, { bodies: ["Box"], matrix: [1, 0, 0, 0, 0, 1, 0, 5, 0, 0, 1, 0] }));
    expectBox(ops, "Box", [5, 0, 0], [45, 30, 20]);
    expectReopens(ops);
  });

  it("keeps the move in the part when the part's placement changes later", () => {
    const { ops, comp } = placed();
    must(move(ops, { bodies: ["Box"], translate: [10, 0, 0] }));
    must(ops.execute("occurrence.move", { occurrence: comp, translate: [0, 0, 40], move_grounded: true }, meta(ops, "move the part")));
    expectBox(ops, "Box", [0, -10, 0], [40, 20, 20]);
    expectReopens(ops);
  });

  it("copies another component's body into the active one, where it stood", () => {
    const { ops } = placed();
    must(ops.component.activate({ component: "root" }, meta(ops, "the design")));
    const c = must(move(ops, { bodies: ["Box"], translate: [0, 0, 30], copy: true }));
    expectBox(ops, "Box (2)", [70, 0, 30], [100, 40, 50]);
    bossOn(ops, { step: c.feature, role: "top" }, "Box (2)", [85, 20, 50]);
    expectBox(ops, "Box (2)", [70, 0, 30], [100, 40, 55]);
    expectReopens(ops);
  });
});

describe("solid.move beside other commands", () => {
  it("moves surface bodies, and a thicken after a move of several takes the one it names", () => {
    const ops = fresh();
    for (const [name, x] of [["SheetA", 0], ["SheetB", 100]] as const) {
      must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
      must(ops.sketch.line({ points: [[x, 0], [x + 20, 0]] }, meta(ops, "a line")));
      must(ops.sketch.finish({}, meta(ops, "done")));
      must(ops.surface.extrude({ curves: ["l1"], distance: 10, name }, meta(ops, "a sheet")));
    }
    must(move(ops, { bodies: ["SheetA", "SheetB"], translate: [0, 0, 5] }));
    const t = must(ops.surface.thicken({ bodies: ["SheetB"], thickness: 2, symmetric: true, name: "Plate" }, meta(ops, "thicken B")));
    expect(t.evaluation.status).toBe("ok");
    expectBox(ops, "Plate", [100, -1, 5], [120, 1, 15]);
    // A move after the thicken leaves the plate where it is; one before it takes it along.
    must(move(ops, { bodies: ["SheetB"], translate: [0, 0, 50] }));
    expectBox(ops, "Plate", [100, -1, 5], [120, 1, 15]);
    expectReopens(ops);
  });

  it("goes with its component: a pasted copy keeps the move", () => {
    const ops = fresh();
    const part = must(ops.component.create({ name: "Part" }, meta(ops, "a part"))).component!;
    const { extrude } = box(ops);
    must(move(ops, { bodies: ["Box"], axis: [1, 0, 0], angle: 90 }));
    bossOn(ops, { step: extrude.feature, role: "top" }, "Box", [20, -20, 15]);
    must(move(ops, { bodies: ["Box"], translate: [0, 0, 100], copy: true, name: "Upper" }));
    expectBox(ops, "Upper", [0, -25, 100], [40, 0, 130]);
    const pasted = must(ops.execute("component.paste_new", { component: part, translate: [200, 0, 0] }, meta(ops, "an independent copy")));
    const inside = ops.getState().bodies.filter((b) => !["Box", "Upper"].includes(b.name));
    expect(ops.getState().steps.every((s) => s.status === "ok")).toBe(true);
    expect(pasted.component).toBeTruthy();
    expect(inside.map((b) => [b.measures.bbox.min, b.measures.bbox.max].flat().map(Math.round))).toEqual([[0, -25, 0, 40, 0, 30], [0, -25, 100, 40, 0, 130]]);
    // The copy is its own: a change of the original leaves it.
    must(ops.amend(extrude.feature, { distance: 30 }, meta(ops, "taller")));
    expect(measures(ops, inside[0]!.name).bbox.min[1]).toBeCloseTo(-25, 6);
    expectBox(ops, "Box", [0, -35, 0], [40, 0, 30]);
    expectReopens(ops);
  });

  it("a pasted copy finds an edge named before a step outside the component moved its body", () => {
    // Moved by less than its width, by exactly its width (where another face then stands at the old place) and clear of it.
    for (const dx of [7, 40, 500]) {
      const ops = fresh();
      const part = must(ops.component.create({ name: "Part" }, meta(ops, "a part"))).component!;
      const { extrude } = box(ops);
      must(ops.component.activate({ component: "root" }, meta(ops, "the design")));
      must(move(ops, { bodies: ["Box"], translate: [dx, 0, 0] }));
      must(ops.component.activate({ component: part }, meta(ops, "the part")));
      must(ops.solid.fillet({ edges: [{ step: extrude.feature, role: "side:l2|top" }], radius: 3 }, meta(ops, "round it")));
      must(ops.component.pasteNew({ component: part, translate: [0, 200, 0] }, meta(ops, "an independent copy")));
      expect(ops.getState().steps.every((s) => s.status === "ok")).toBe(true);
      const [box1, copy] = ops.getState().bodies.map((b) => b.measures);
      expect(copy!.volume_mm3).toBeCloseTo(box1!.volume_mm3!, 6);
      expectClose(copy!.center_of_mass!, box1!.center_of_mass!, 1e-6); // each in its own component's coordinates
    }
  });

  it("component.move_features takes a body and a cut that names no target, and leaves the body's move where it is", () => {
    const ops = fresh();
    const part = must(ops.component.create({ name: "Part" }, meta(ops, "a part"))).component!;
    must(ops.component.activate({ component: "root" }, meta(ops, "the design")));
    const { sketch, extrude } = box(ops);
    must(move(ops, { bodies: ["Box"], translate: [5, 0, 0] }));
    const pocket = must(ops.sketch.create({ plane: "XY" }, meta(ops, "a pocket")));
    must(ops.sketch.rectangleTwoPoint({ p0: [10, 5], p1: [15, 10] }, meta(ops, "its outline")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const cut = must(ops.solid.extrude({ distance: 4, operation: "cut" }, meta(ops, "cut it")));
    must(ops.component.moveFeatures({ features: [sketch.feature, extrude.feature, pocket.feature, cut.feature], component: part }, meta(ops, "into the part")));
    expect(ops.getState().steps.every((s) => s.status === "ok")).toBe(true);
    expect(ops.getState().bodies.map((b) => b.component)).toEqual([part]);
    expectBox(ops, "Box", [5, 0, 0], [45, 30, 20]);
    expect(measures(ops, "Box").volume_mm3).toBeCloseTo(24000 - 100, 6);
    expectReopens(ops);
  });

  it("a cut that split a face, and a combine that took a body in, are found through a move", () => {
    const ops = fresh();
    const a = box(ops, { name: "A" }).extrude;
    const b = box(ops, { name: "B", p0: [40, 0], p1: [60, 30], distance: 30 }).extrude;
    const j = must(ops.solid.combine({ target: "A", tools: ["B"] }, meta(ops, "join")));
    must(move(ops, { bodies: ["A"], translate: [0, 0, 100] }));
    // Both tops: the target's by its maker, the taken-in body's by the combine that took it.
    bossOn(ops, { step: a.feature, role: "top" }, "A", [20, 15, 120], 3);
    const role = j.faces!.find((f) => f.role === `${b.feature}:top`)!.role;
    bossOn(ops, { step: j.feature, role }, "A", [50, 15, 130], 7);
    expectBox(ops, "A", [0, 0, 100], [60, 30, 137]);
    expectReopens(ops);
  });
});

describe("solid.move refuses", () => {
  it("what it cannot do, by name, and lands nothing", () => {
    const ops = fresh();
    const { extrude } = box(ops);
    const revision = ops.getState().revision;
    const no = (params: Record<string, unknown>, why: RegExp) => expect(refused(ops.execute("solid.move", params, meta(ops, "bad")), "BadParams").what).toMatch(why);
    no({ translate: [1, 0, 0] }, /bodies/);
    no({ bodies: ["Nope"], translate: [1, 0, 0] }, /no body `Nope`/);
    no({ bodies: ["Box", "Box"], translate: [1, 0, 0] }, /once/);
    no({ bodies: ["Box"] }, /how to move/);
    no({ bodies: ["Box"], translate: [1, 0] }, /translate/);
    no({ bodies: ["Box"], translate: [1, 0, null] }, /translate/);
    no({ bodies: ["Box"], axis: [0, 0, 0], angle: 10 }, /non-zero/);
    no({ bodies: ["Box"], axis: [0, 0, 1] }, /angle/);
    no({ bodies: ["Box"], translate: [1, 0, 0], matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] }, /matrix/);
    no({ bodies: ["Box"], tolerance: 0.1, translate: [1, 0, 0] }, /tolerance/);
    no({ bodies: ["Box"], about: { edge: { step: extrude.feature, role: "nope" } }, angle: 10 }, /axis/);
    no({ bodies: ["Box"], translate: [1, 0, 0], name: "Other" }, /name.*without copy/);
    // A refusal of the edge or face points at it, not into a list.
    expect(refused(ops.execute("solid.mirror", { bodies: ["Box"], plane: { face: { step: "x", role: "top" } } }, meta(ops, "bad")), "UnresolvedReference").context["pointer"]).toBe("/plane/face");
    no({ bodies: ["Box"], translate: [1, 0, 0], occurrences: ["o"] }, /occurrence\.copy/);
    no({ bodies: ["Box"], translate: [1, 0, 0], carry: ["p"] }, /construction/);
    no({ bodies: ["Box"], translate: [1, 0, 0], leave: ["p"] }, /construction/);
    no({ bodies: ["Box"], translate: [1, 0, 0], copy: true, name: "Box" }, /no other body/);
    refused(ops.execute("solid.move", { bodies: ["Box"], about: { edge: { step: extrude.feature, role: "nope" } }, axis: [0, 0, 1], angle: 10 }, meta(ops, "bad")), "UnresolvedReference");
    expect(ops.getState().revision).toBe(revision);
    const m = must(move(ops, { bodies: ["Box"], translate: [1, 0, 0] }));
    expect(refused(ops.amend(m.feature, { copy: true }, meta(ops, "bad")), "BadParams").what).toMatch(/copy.*unchanged/);
    must(ops.amend(m.feature, { translate: null, angle: 90 }, meta(ops, "turn instead")));
    expectBox(ops, "Box", [-30, 0, 0], [0, 40, 20]);
  });

  it("a face it turns about that is gone puts the move in conflict, answered by another round face or by dropping the move", () => {
    const ops = fresh();
    const { extrude } = box(ops);
    const edge = extrude.edges!.find((e) => e.role.includes("top"))!.role;
    const f = must(ops.solid.fillet({ edges: [{ step: extrude.feature, role: edge }], radius: 3 }, meta(ops, "a round")));
    const round = f.faces!.find((x) => x.role.includes("blend("))!.role;
    const m = must(move(ops, { bodies: ["Box"], about: { face: { step: f.feature, role: round } }, axis: [0, 0, 1], angle: 0, translate: [0, 0, 1] }));
    must(ops.retract(f.feature, meta(ops, "no round")));
    const c = ops.getState().conflicts.find((x) => x.ownerStep === m.feature)!;
    expect(c.ref).toEqual({ step: f.feature, role: round });
    expect(refused(ops.resolve(c.conflictKey, { rebind: { step: extrude.feature, role: "top" } }, meta(ops, "a flat face")), "BadParams").what).toMatch(/not a cylinder/);
    must(ops.resolve(c.conflictKey, { retract: true }, meta(ops, "no move then")));
    expect(stepOf(ops, m.feature).status).toBe("retracted");
    expectBox(ops, "Box", [0, 0, 0], [40, 30, 20]);
  });

  it("a move whose round face is gone turns about the one it is given instead", () => {
    const ops = fresh();
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a pin's sketch")));
    must(ops.execute("sketch.circle.center", { center: [100, 0], diameter: 10 }, meta(ops, "a pin")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const pin = must(ops.solid.extrude({ distance: 5, name: "Pin" }, meta(ops, "a pin")));
    const { extrude } = box(ops);
    const upright = extrude.edges!.find((e) => /side:.*\|side:/.test(e.role))!.role;
    const f = must(ops.solid.fillet({ edges: [{ step: extrude.feature, role: upright }], radius: 3 }, meta(ops, "a round")));
    const round = f.faces!.find((x) => x.role.includes("blend("))!.role;
    const m = must(move(ops, { bodies: ["Box"], about: { face: { step: f.feature, role: round } }, axis: [0, 0, 1], angle: 90 }));
    must(ops.retract(f.feature, meta(ops, "no round")));
    const c = ops.getState().conflicts.find((x) => x.ownerStep === m.feature)!;
    const wall = pin.faces!.find((x) => x.role.startsWith("side:"))!.role;
    must(ops.resolve(c.conflictKey, { rebind: { step: pin.feature, role: wall } }, meta(ops, "about the pin")));
    expect(stepOf(ops, m.feature).status).toBe("ok");
    // (x, y) goes to (100 - y, x - 100) about the pin's axis.
    expectBox(ops, "Box", [70, -100, 0], [100, -60, 20]);
    expectReopens(ops);
  });

  it("amends that would make a step refer to a later one, copy two bodies, or lose the copy's name", () => {
    const ops = fresh();
    const { extrude } = box(ops);
    box(ops, { p0: [100, 0], p1: [110, 10], distance: 5, name: "Other" });
    const upright = extrude.edges!.find((e) => /side:.*\|side:/.test(e.role))!.role;
    const turn = must(move(ops, { bodies: ["Box"], about: { edge: { step: extrude.feature, role: upright } }, axis: [0, 0, 1], angle: 10 }));
    const copy = must(move(ops, { bodies: ["Box"], translate: [0, 0, 50], copy: true, name: "Copy" }));
    const later = box(ops, { p0: [200, 0], p1: [210, 10], distance: 5, name: "Later" }).extrude;
    const revision = ops.getState().revision;
    const no = (step: string, params: Record<string, unknown>, why: RegExp) => expect(refused(ops.amend(step, params, meta(ops, "bad")), "BadParams").what).toMatch(why);
    no(turn.feature, { about: { edge: { step: later.feature, role: upright } } }, /before/);
    no(copy.feature, { bodies: ["Box", "Other"] }, /one body/);
    no(copy.feature, { name: null }, /keeps a name/);
    no(copy.feature, { name: "Other" }, /no other body/);
    expect(ops.getState().revision).toBe(revision);
  });

  it("to run while a sketch is open", () => {
    const ops = fresh();
    box(ops);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    const revision = ops.getState().revision;
    for (const r of [move(ops, { bodies: ["Box"], translate: [1, 0, 0] }), ops.solid.mirror({ bodies: ["Box"], plane: "YZ" }, meta(ops, "bad"))]) {
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.what).toMatch(/sketch/i);
    }
    expect(ops.getState().revision).toBe(revision);
  });
});
