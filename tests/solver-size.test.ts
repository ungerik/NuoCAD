// How large a sketch the solver's file takes: up to upstream's 4,000 unknowns in one connected group
// (tests/svg-import.test.ts holds what is refused past that).

import { describe, expect, it } from "vitest";
import { addConstraint, addLine, addPoint, emptySketch, lineEnds, type SketchLine, type SketchModel } from "../src/sketch/model.js";
import { solver } from "./support.js";

/** A stair of `n` lines drawn a little off: each upright or level by turns and 5 long, all of them one group. */
function stair(n: number): SketchModel {
  const m = emptySketch();
  let from = addPoint(m, [0, 0]).id;
  for (let i = 0; i < n; i++) {
    const to = addPoint(m, [Math.floor((i + 1) / 2) * 5 + 0.1, Math.floor(i / 2 + 1) * 5 - 0.1]).id, { id } = addLine(m, from, to);
    addConstraint(m, { kind: i % 2 ? "horizontal" : "vertical", curve: id });
    addConstraint(m, { kind: "length", curve: id, value: 5 });
    from = to;
  }
  return m;
}

describe("a large sketch", () => {
  // Value: protects=a group of any size up to the solver's limit solves; fails_when=the solver's file runs out of the work
  // upstream allows one edit, which a 32-bit build cuts from 256e9 to 4.3e9 operations (two rounds at 1,200 unknowns), and
  // nothing solves it without (kernel/sketch/src/solve.rs after_edit); why_new=step KS3 of docs/plans/2026-12-27-occt-kernel-module.md lifts the limit of 600; seam=none;
  // no_claim=how long it takes (under a second at the limit when written).
  it.each([150, 600, 1999])("solves %i lines in one group", (n) => {
    const m = stair(n);
    expect(solver.solve(m)).toMatchObject({ status: "ok", dof: 2, redundant: [] });
    for (const c of m.curves) {
      const [a, b] = lineEnds(m, c as SketchLine);
      expect(Math.hypot(b[0] - a[0], b[1] - a[1])).toBeCloseTo(5, 6);
    }
  });

  it("refuses a conflict in one by its constraint, and moves nothing", () => {
    const m = stair(600);
    const { id } = addConstraint(m, { kind: "length", curve: m.curves[300]!.id, value: 6 });
    const before = structuredClone(m);
    const r = solver.solve(m);
    expect(r.status).toBe("failed");
    expect(r.conflicting).toContain(id);
    expect(m).toEqual(before);
  });
});
