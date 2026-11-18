// Trim at a tangent point, and fillets and chamfers of the corners sketch.fillet and the chamfers took no corner from
// before: lines that share no end, a radius that uses up a whole line, and corners with an arc. Ported from solidcraft's
// crates/engine/src/cmd/sketch_modify.rs (cut_points, meet_lines, fillet_corner, round_corner) at 578451de, against its
// sketch_modify_tests.rs and sketch_corner_tests.rs, called through PilotCadOps as an agent would.

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import { expectClose, kernel, meta, must, solver } from "./support.js";

function open(): PilotCadOps {
  const ops = new PilotCadOps(kernel, solver);
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
  return ops;
}

const view = (ops: PilotCadOps) => ops.sketches().at(-1)!;
const pos = (ops: PilotCadOps, id: string) => view(ops).points.find((p) => p.id === id)!.pos;
const curve = (ops: PilotCadOps, id: string) => view(ops).curves.find((c) => c.id === id);

describe("sketch.trim at a tangent point", () => {
  // Value: protects=upstream trim_cuts_a_line_at_its_tangent_point_on_a_circle (#5074): lines the solver made tangent to
  // a circle touch it within rounding noise, and each is trimmed back to its tangent point, the belt shape and two
  // parallel lines alike; fails_when=the touch is not a cut (trim deletes the whole line); why_new=TODOS at 2741cd9a
  // (c0da9fe8); seam=solver; no_claim=none.
  it("cuts a line at its tangent point on a circle (#5074)", () => {
    const belt = [[[30, 0], [-8, 12], [-7, 12.5]], [[30, 0], [-8, -12], [-7, -12.5]]] as const;
    const parallel = [[[-20, 11], [20, 11], [-15, 10]], [[-20, -11], [20, -11], [-15, -10]]] as const;
    for (const [name, lines] of [["belt", belt], ["parallel", parallel]] as const) {
      const ops = open();
      must(ops.sketch.circleCenter({ center: [0, 0], radius: 10 }, meta(ops, "a circle")));
      for (const [a, b] of lines) must(ops.sketch.line({ points: [[...a], [...b]], connect: false, infer: false }, meta(ops, "a line")));
      must(ops.sketch.constraintTangent({ a: "l1", b: "c1" }, meta(ops, "l1 tangent")));
      must(ops.sketch.constraintTangent({ a: "l2", b: "c1" }, meta(ops, "l2 tangent")));
      for (const [line, [, , at]] of [["l1", lines[0]], ["l2", lines[1]]] as const) {
        must(ops.sketch.trim({ curve: line, at: [...at] }, meta(ops, `trim ${line} past its tangent point`)));
        expect(curve(ops, line), `${name}: ${line} is trimmed, not deleted`).toBeDefined();
        const c = curve(ops, "c1") as { center: string; r: number };
        const ctr = pos(ops, c.center), l = curve(ops, line) as { start: string; end: string };
        const touches = [l.start, l.end].some((e) => Math.abs(Math.hypot(pos(ops, e)[0] - ctr[0], pos(ops, e)[1] - ctr[1]) - c.r) < 1e-6);
        expect(touches, `${name}: ${line} ends at its tangent point`).toBe(true);
      }
      expect(view(ops).curves, `${name}: the circle and both lines stay`).toHaveLength(3);
    }
  });
});
