// A sketch in its connected groups (src/sketch/groups.ts), and what the solver makes of them (src/sketch/planegcs.ts): a
// large sketch's solve leaves out the groups that stand solved and answers here, to the last bit, what the solve of the
// whole answers (planegcs.ts solve names the rare exception), and what the constraints determine is read group by group.

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { GcsWrapper } from "@salusoft89/planegcs";
import { connectedGroups } from "../src/sketch/groups.js";
import { addArc, addCircle, addConstraint, addLineAt, addPoint, curveById, curvePoints, emptySketch, pointById, type SketchModel } from "../src/sketch/model.js";
import { initPlanegcsSolver } from "../src/sketch/planegcs.js";
import type { SolveOptions } from "../src/sketch/solver.js";

let solver: Awaited<ReturnType<typeof initPlanegcsSolver>>;
beforeAll(async () => {
  solver = await initPlanegcsSolver();
});
afterEach(() => vi.restoreAllMocks());

/** A rectangle with its lower left corner at (x, y), horizontal and vertical by its constraints, `slack` mm off them. */
function rectangle(m: SketchModel, x: number, y: number, w: number, h: number, slack = 0): string[] {
  const a = addLineAt(m, { pos: [x, y] }, { pos: [x + w, y + slack] });
  const b = addLineAt(m, { pos: [0, 0], ref: a.end }, { pos: [x + w, y + h] });
  const c = addLineAt(m, { pos: [0, 0], ref: b.end }, { pos: [x, y + h] });
  const d = addLineAt(m, { pos: [0, 0], ref: c.end }, { pos: [0, 0], ref: a.start });
  for (const l of [a, c]) addConstraint(m, { kind: "horizontal", curve: l.id });
  for (const l of [b, d]) addConstraint(m, { kind: "vertical", curve: l.id });
  return [a.id, b.id, c.id, d.id];
}

/** `n` × `n` rectangles, each a group; every third has its width dimensioned, every fourth holds a circle by its corner. */
function plate(n: number): SketchModel {
  const m = emptySketch();
  for (let i = 0; i < n * n; i++) {
    const [bottom] = rectangle(m, 10 + (i % n) * 30, 10 + Math.floor(i / n) * 30, 20, 16);
    if (i % 3 === 0) addConstraint(m, { kind: "length", curve: bottom!, value: 20 });
    if (i % 4 === 0) {
      const c = addCircle(m, { pos: [15 + (i % n) * 30, 15 + Math.floor(i / n) * 30] }, 3);
      addConstraint(m, { kind: "distance", a: curvePoints(curveById(m, bottom!))[0]!, b: c.center, value: Math.hypot(5, 5) });
    }
  }
  return m;
}

/** Both solves of `m`: as the app has it, and of the whole sketch at once. */
function bothWays(m: SketchModel, options: SolveOptions = {}) {
  const own = structuredClone(m), whole = structuredClone(m);
  const report = solver.solve(own, options);
  return { own, whole, report, wholeReport: solver["solveAsOne"](whole, options) };
}

describe("connectedGroups", () => {
  it("joins what constraints and shared points join, and nothing through fixed geometry", () => {
    const m = emptySketch();
    const one = rectangle(m, 10, 10, 20, 10), two = rectangle(m, 50, 10, 20, 10);
    const loose = addPoint(m, [100, 100]);
    const { groups, fixed } = connectedGroups(m);
    expect(groups.map((g) => g.curves.map((c) => c.id))).toEqual([one, two, []]);
    expect(groups[2]!.points).toEqual([loose]);
    expect(groups.map((g) => g.constraints.length)).toEqual([4, 4, 0]);
    expect(fixed).toEqual([]);
    // Both held against the origin: still two, each with the origin in it.
    for (const l of [one[0]!, two[0]!]) addConstraint(m, { kind: "point_line_distance", point: "origin", curve: l, value: 10 });
    const held = connectedGroups(m).groups;
    expect(held.map((g) => g.points.some((p) => p.id === "origin"))).toEqual([true, true, false]);
    // A driven dimension between them measures and joins nothing; a driving one joins them.
    addConstraint(m, { kind: "distance_x", a: m.points[1]!.id, b: loose.id, value: 90 }, true);
    expect(connectedGroups(m).groups).toHaveLength(3);
    addConstraint(m, { kind: "equal", a: one[0]!, b: two[0]! });
    expect(connectedGroups(m).groups.map((g) => g.curves.length)).toEqual([8, 0]);
  });

  it("names a constraint among fixed points alone, which is in no group", () => {
    const m = emptySketch();
    const a = addPoint(m, [0, 5], undefined, true);
    const k = addConstraint(m, { kind: "vertical_points", a: "origin", b: a.id });
    rectangle(m, 10, 10, 5, 5);
    const { groups, fixed } = connectedGroups(m);
    expect(groups).toHaveLength(1);
    expect(fixed).toEqual([k]);
  });
});

describe("a solve of a large sketch", () => {
  it("answers what the solve of the whole does, to the last bit, for a dimension, a drag, a radius and a loose addition", () => {
    const m = plate(6);
    expect(solver.solve(m).status).toBe("ok");
    const drag = m.points.find((p) => !p.fixed)!;
    const cases: [string, SketchModel, SolveOptions][] = [];
    const dimensioned = structuredClone(m);
    addConstraint(dimensioned, { kind: "length", curve: dimensioned.curves.find((c) => c.type === "line" && c.id !== "l1")!.id, value: 21.5 });
    cases.push(["a dimension", dimensioned, {}]);
    cases.push(["a drag", m, { toward: { points: [[drag.id, [drag.pos[0] - 3, drag.pos[1] + 2]]] } }]);
    const circle = m.curves.find((c) => c.type === "circle")!;
    cases.push(["a circle's radius dragged", m, { toward: { radii: [[circle.id, 4.5]] } }]);
    const drawn = structuredClone(m);
    rectangle(drawn, 300, 40, 12, 9, 0.3);
    cases.push(["a rectangle drawn askew", drawn, {}]);
    const joined = structuredClone(m);
    addConstraint(joined, { kind: "equal", a: "l1", b: "l6" });
    cases.push(["two groups joined", joined, {}]);
    for (const [name, model, options] of cases) {
      const { own, whole, report, wholeReport } = bothWays(model, options);
      expect(report.status, name).toBe("ok");
      expect(report, name).toEqual(wholeReport);
      expect(own.points, name).toEqual(whole.points);
      expect(own.curves, name).toEqual(whole.curves);
      if (options.toward?.radii) expect(own.curves.find((c) => c.id === circle.id), name).toMatchObject({ r: expect.closeTo(4.5, 9) });
    }
  });

  it("puts what stands solved in the system as constants, and what is dragged as unknowns", () => {
    const m = plate(5);
    solver.solve(m);
    const constant = vi.spyOn(GcsWrapper.prototype, "push_primitive");
    const drag = m.points.find((p) => !p.fixed)!;
    solver.solve(structuredClone(m), { toward: { points: [[drag.id, [drag.pos[0] + 1, drag.pos[1]]]] } });
    const driving = constant.mock.calls.map(([x]) => x as { type: string; driving?: boolean }).filter((x) => x.type === "horizontal_l" || x.type === "vertical_l" || x.type === "horizontal_pp" || x.type === "vertical_pp");
    const left = driving.filter((x) => x.driving !== false).length;
    expect(driving.length).toBeGreaterThanOrEqual(4 * 25);
    expect(left).toBeGreaterThanOrEqual(4);
    expect(left).toBeLessThanOrEqual((driving.length / 25) * 2);
  });

  it("solves whole when a constraint is redundant, and names it", () => {
    const m = plate(5);
    addConstraint(m, { kind: "parallel", a: "l1", b: "l3" });
    const { report, wholeReport, own, whole } = bothWays(m);
    expect(report.redundant.length).toBeGreaterThan(0);
    expect(report).toEqual(wholeReport);
    expect(own.points).toEqual(whole.points);
  });

  it("reports a conflict where it is, and moves nothing", () => {
    const m = plate(5);
    const k = addConstraint(m, { kind: "length", curve: "l1", value: 35 });
    const { own, report, wholeReport } = bothWays(m);
    expect(report.status).toBe("failed");
    expect(report).toEqual(wholeReport);
    expect(report.conflicting).toContain(k.id);
    expect(own.points).toEqual(m.points);
  });

  // The whole system of 900 points is past planegcs's memory: this sketch could not be drawn before.
  it("solves a sketch of 225 rectangles", () => {
    const m = plate(15);
    expect(m.points.length).toBeGreaterThan(900);
    const { id, pos } = m.points[1]!;
    const report = solver.solve(m, { toward: { points: [[id, [pos[0] - 4, pos[1] - 2]]] } });
    expect(report.status).toBe("ok");
    expect(pointById(m, id).pos[1]).toBeCloseTo(pos[1] - 2, 6);
  });
});

describe("what the constraints determine, group by group", () => {
  it("is what each group determines on its own, and what fixed points hold", () => {
    const m = emptySketch();
    const [bottom, right] = rectangle(m, 0, 0, 20, 10);
    addConstraint(m, { kind: "coincident", a: "origin", b: m.points[1]!.id });
    addConstraint(m, { kind: "length", curve: bottom!, value: 20 });
    addConstraint(m, { kind: "length", curve: right!, value: 10 });
    const free = rectangle(m, 40, 0, 20, 10);
    solver.solve(m);
    const d = solver.determined(m);
    expect([...d.curves]).toEqual(["l1", "l2", "l3", "l4"]);
    expect(d.points.has("origin")).toBe(true);
    for (const id of free) expect(d.curves.has(id)).toBe(false);
  });

  // Read over the whole sketch at once, the rounded corner of two lines on the axes was taken for free as soon as three
  // free parts lay beside it (2026-12-22): the redundancy a held point is told by was lost among theirs.
  it("reads a part that is held as held, whatever else in the sketch is free", () => {
    const m = emptySketch();
    const along = addLineAt(m, { pos: [2, 0] }, { pos: [37, 0] }), up = addLineAt(m, { pos: [0, 28] }, { pos: [0, 2] });
    const corner = addPoint(m, [0, 0]);
    addConstraint(m, { kind: "horizontal", curve: along.id });
    addConstraint(m, { kind: "vertical", curve: up.id });
    addConstraint(m, { kind: "coincident", a: "origin", b: corner.id });
    for (const curve of [along.id, up.id]) addConstraint(m, { kind: "point_on_curve", point: corner.id, curve });
    const arc = addArc(m, { pos: [2, 2] }, { pos: [0, 2], ref: up.end }, { pos: [2, 0], ref: along.start });
    for (const b of [along.id, up.id]) addConstraint(m, { kind: "tangent", a: arc.id, b });
    addConstraint(m, { kind: "radius", curve: arc.id, value: 2 });
    const held = { points: ["origin", along.start, up.end, corner.id, arc.center], curves: [arc.id] };
    const read = () => {
      expect(solver.solve(m).status).toBe("ok");
      const d = solver.determined(m);
      return { points: [...d.points], curves: [...d.curves] };
    };
    expect(read()).toEqual(held);
    addCircle(m, { pos: [60, 20] }, 3);
    addLineAt(m, { pos: [50, 40] }, { pos: [60, 40] });
    addLineAt(m, { pos: [50, 10] }, { pos: [105, 10] });
    expect(read()).toEqual(held);
  });
});
