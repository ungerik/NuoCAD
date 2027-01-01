// Where the groove of solid.thread starts (tests/thread.test.ts holds its other tests). A file of its own, since vitest runs a
// file's tests one after another and these are the longest of them. CI divides both files by test (tests/shards.ts).

import { beforeAll, describe, expect, it } from "vitest";
import { DesignOps } from "../src/ops/cadops.js";
import type { ThreadParams } from "../src/ops/threadcut.js";
import { expectClose, kernel, meta, must, refused, solver } from "./support.js";

const measured = (ops: DesignOps) => must(ops.inspect.measure({ body: "Body1" })).bodies[0]!.measures;
const rel = (a: number, b: number) => Math.abs(a - b) / Math.abs(b);
const thread = (ops: DesignOps, params: ThreadParams) => ops.solid.thread(params, meta(ops, "a thread"));

/** A sketch circle of radius 5 extruded 3.5 along Z; its round wall. */
function circle(ops: DesignOps) {
  must(ops.sketch.create({ plane: { origin: [0, 0, 0], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "a plane")));
  must(ops.sketch.circleCenter({ center: [0, 0], radius: 5 }, meta(ops, "a circle")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  const made = must(ops.solid.extrude({ distance: 3.5, operation: "new" }, meta(ops, "a cylinder")));
  return { step: made.feature!, role: made.faces!.map((f) => f.role).filter((x) => /side:/.test(x)).at(-1)! };
}

describe("where a modelled thread's groove starts (upstream #29831)", () => {
  type Turn = readonly [axis: readonly [number, number, number], angle: number];
  const run = (ops: DesignOps, id: string, params: Record<string, unknown>) => must(ops.execute(id, params, meta(ops, id)));
  /** An M10 rod 3.5 long (no whole number of turns) from the origin along `axis`, as a Cylinder or as a sketch circle extruded along Z; its round wall. */
  const rod = (ops: DesignOps, made: "cylinder" | "circle" | "revolved", axis: readonly number[] = [0, 0, 1]) => {
    if (made === "cylinder") return { step: run(ops, "solid.cylinder", { radius: 5, height: 3.5, axis, name: "Body1" }).feature, role: "side" };
    if (made === "circle") return circle(ops);
    must(ops.sketch.create({ plane: "XZ" }, meta(ops, "a half section")));
    run(ops, "sketch.rectangle.two_point", { p0: [0, 0], p1: [5, 3.5] });
    must(ops.sketch.finish({}, meta(ops, "done")));
    const r = run(ops, "solid.revolve", { axis: "Z", name: "Body1" });
    return { step: r.feature, role: ops.getState().steps.find((s) => s.stepId === r.feature)!.topology!.faces.find((x) => x.role.startsWith("side:") && Math.abs(Math.hypot(x.center[0], x.center[1]) - 5) < 5 && Math.abs(x.normal[2]) < 1e-6)!.role };
  };
  /** The rod threaded, turned before the thread or after it; its volume and its centre of mass, which the groove moves off
   *  the axis. */
  const threaded = (made: Parameters<typeof rod>[1], turn?: { by: Turn; first: boolean }, extra: Partial<ThreadParams> = {}, axis?: readonly number[]) => {
    const ops = new DesignOps(kernel, solver);
    const face = rod(ops, made, axis);
    const turned = () => run(ops, "solid.move", { bodies: ["Body1"], axis: turn!.by[0], angle: turn!.by[1] }).feature!;
    if (turn?.first) turned();
    const step = must(thread(ops, { face, designation: "M10", modeled: true, ...extra })).feature!;
    const move = turn && !turn.first ? turned() : undefined;
    return { ops, step, move, ...weighed(ops) };
  };
  const weighed = (ops: DesignOps) => ({ volume: measured(ops).volume_mm3!, centre: measured(ops).center_of_mass! });
  const same = (a: ReturnType<typeof weighed>, b: ReturnType<typeof weighed>) => {
    expect(rel(a.volume, b.volume)).toBeLessThan(1e-7);
    expectClose(a.centre, b.centre, 1e-6);
  };
  describe.each([["a Cylinder", "cylinder"], ["an extruded circle", "circle"]] as const)("turns with the part, on %s", (_, made) => {
    // Threaded once, for a thread takes the kernel a second: each test then turns it on from the turn of the test before, which
    // it gives the rod itself, since CI runs these tests in different processes.
    let rod: ReturnType<typeof threaded>;
    beforeAll(() => void (rod = threaded(made, { by: [[0, 1, 0], 45], first: false })));

    it.each<[...Turn, before: Turn]>([
      [[0, 0, 1], 90, [[0, 1, 0], 45]],
      [[1, 0, 0], 180, [[0, 0, 1], 90]],
      [[0, 0, 1], 30, [[1, 0, 0], 180]],
    ])("threaded and then turned, or turned and then threaded: about %j by %d°", (axis, angle, before) => {
      for (const [a, by] of [before, [axis, angle]] as const) must(rod.ops.amend(rod.move!, { axis: a, angle: by }, meta(rod.ops, "another turn")));
      const after = weighed(rod.ops);
      expect(Math.hypot(after.centre[0], after.centre[1])).toBeGreaterThan(1e-3);
      same(threaded(made, { by: [axis, angle], first: true }), after);
    });
  });

  it.each([[[0, 0, 1]], [[1, 0, 0]], [[0, 1, 0]], [[0, 0, -1]]])("lies where it did on a rod along the world axis %j", (axis) => {
    same(threaded("cylinder", undefined, {}, axis), threaded("cylinder", undefined, { start_on_face: false }, axis));
  });

  it("stays on the world axes with start_on_face false, and on a wall whose making says nothing of it", () => {
    const by: Turn = [[0, 0, 1], 90];
    same(threaded("cylinder", { by, first: true }, { start_on_face: false }), threaded("cylinder"));
    same(threaded("revolved", { by, first: true }), threaded("revolved"));
  });

  it("moves to the world axes and back by an edit, and a cosmetic thread cut by an edit starts on the wall", () => {
    const by: Turn = [[0, 0, 1], 90];
    const { ops, step, centre } = threaded("cylinder", { by, first: true });
    const world = threaded("cylinder", { by, first: true }, { start_on_face: false });
    const now = () => measured(ops).center_of_mass!;
    must(ops.amend(step, { start_on_face: false }, meta(ops, "on the world axes")));
    expectClose(now(), world.centre, 1e-6);
    must(ops.amend(step, { modeled: false, start_on_face: null }, meta(ops, "cosmetic")));
    must(ops.amend(step, { modeled: true }, meta(ops, "cut")));
    expectClose(now(), centre, 1e-6);
    expect(refused(thread(new DesignOps(kernel, solver), { face: { step: "x", role: "side" }, start_on_face: "yes" as never }), "BadParams").what).toMatch(/start_on_face.*true or false/);
  });
});
