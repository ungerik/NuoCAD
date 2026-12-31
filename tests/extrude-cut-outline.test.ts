// A picked region whose outline another curve comes to cut (upstream profile_fallback_tests.rs, #41105 and #41529 at
// ca999a7d): a hole moved over a plate's edge stays out as a notch, a circle beside the plate that grows into it cuts one,
// and a line drawn across it keeps both pieces. The volumes and the notes are upstream's. Called through PilotCadOps as an
// agent calls it.

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import type { Entry } from "../src/log/document.js";
import { kernel, meta, must, reopened, solver } from "./support.js";

type Call = [string, Record<string, unknown>];
const session = () => new PilotCadOps(kernel, solver);
const run = (ops: PilotCadOps, id: string, params: Record<string, unknown>) => must(ops.execute(id, params, meta(ops, id)));
const parameter = (ops: PilotCadOps, name: string, value: number) => run(ops, "parameters.change", { name, expression: `${value} mm` });
const total = (ops: PilotCadOps) => ops.getState().bodies.reduce((v, b) => v + (b.measures.volume_mm3 ?? NaN), 0);
const extrude = (ops: PilotCadOps) => ops.getState().steps.filter((s) => s.command === "solid.extrude").at(-1)!;
const PI = Math.PI;

/** `calls` in a sketch on XY, then the regions `profiles` extruded. */
function build(ops: PilotCadOps, calls: Call[], extrusion: Record<string, unknown>): string {
  run(ops, "sketch.create", { plane: "XY", name: "S1" });
  for (const [id, p] of calls) run(ops, id, p);
  run(ops, "sketch.finish", {});
  return run(ops, "solid.extrude", { ...extrusion, name: "E1" }).feature!;
}
function edit(ops: PilotCadOps, calls: Call[]) {
  run(ops, "sketch.edit", { sketch: "S1" });
  for (const [id, p] of calls) run(ops, id, p);
  run(ops, "sketch.finish", {});
}
const rectangle = (p0: number[], p1: number[]): Call => ["sketch.rectangle.two_point", { p0, p1 }];
const circle = (center: number[], radius: number): Call => ["sketch.circle.center", { center, radius }];
const placed = (point: string, x: string, y: string): Call[] => [
  ["sketch.dimension", { entities: ["origin", point], type: "distance_x", value: x }],
  ["sketch.dimension", { entities: ["origin", point], type: "distance_y", value: y }],
];
/** The design's one body has the volume, and its extrude says `says` (null: nothing), now and when opened again. */
function expectBody(ops: PilotCadOps, volume: number, says: string | null) {
  for (const s of [ops, reopened(ops)]) {
    const e = extrude(s);
    expect(e.status, e.error).toBe("ok");
    if (says === null) expect(e.warning).toBeUndefined();
    else expect(e.warning).toContain(says);
    expect(s.getState().bodies).toHaveLength(1);
    expect(Math.abs(total(s) - volume)).toBeLessThan(0.01);
  }
}
const picksOf = (ops: PilotCadOps, step: string) => (ops.entries().map((x) => x.entry).filter((x) => (x.kind === "op" || x.kind === "amend") && x.stepId === step).at(-1) as { decided?: { profiles?: unknown } }).decided?.profiles;
/** The design as it would be with its step's recorded picks changed. */
function withPicks(ops: PilotCadOps, step: string, change: (pick: Record<string, unknown>) => Record<string, unknown>): PilotCadOps {
  const entries = ops.entries().map(({ entry: x }) => (x.kind === "op" && x.stepId === step ? { ...x, decided: { ...x.decided, profiles: (x.decided!["profiles"] as Record<string, unknown>[]).map(change) } } : x)) as Entry[];
  return PilotCadOps.fromEntries(kernel, solver, entries);
}

/** The part of a circle of radius 4 that lies on the plate's side of its edge, with the centre `h` inside that edge. */
const holeInside = (h: number) => {
  const r = 4, x = Math.min(r, Math.max(-r, h));
  return PI * r * r - (r * r * Math.acos(x / r) - x * Math.sqrt(r * r - x * x));
};
const ISLANDS = "(islands inside it stay holes)";
/** A plate 40 x 20 with a hole of radius 4 whose centre is at (X, 10), extruded 10 mm. */
function plate(more: Call[] = []) {
  const ops = session();
  parameter(ops, "X", 30);
  const step = build(ops, [rectangle([0, 0], [40, 20]), circle([30, 10], 4), ...placed("c1.center", "X", "10 mm"), ...more], { distance: 10, profiles: [{ point: [20, 10] }] });
  return { ops, step };
}

describe("a picked region whose outline is cut later (#41105)", () => {
  it.each([0.5, 0.1, 0.02, 0.01, 0.005, 0.001])("keeps the hole where it overlaps the edge by only %s mm", (over) => {
    const { ops } = plate();
    must(ops.execute("parameters.change", { name: "X", expression: `${40 + 4 - over} mm` }, meta(ops, "over the edge")));
    expect(extrude(ops).status, extrude(ops).error).toBe("ok");
    // To a tenth of what the overlap takes away.
    const sliver = 10 * holeInside(over - 4);
    expect(Math.abs(total(ops) - (8000 - sliver))).toBeLessThan(sliver / 10);
  });

  it("keeps a hole that moves over the edge out, as a notch, and says so while it does", () => {
    const { ops, step } = plate();
    expect(picksOf(ops, step)).toEqual([{ curves: ["l1", "l2", "l3", "l4"], holes: [["c1"]] }]);
    for (const x of [38, 40, 42, 50, 30]) {
      parameter(ops, "X", x);
      expectBody(ops, (800 - holeInside(40 - x)) * 10, x === 50 || x === 30 ? null : `the profile of S1 bounded by \`l1\`, \`l2\`, \`l3\`, \`l4\` is cut by another curve now; using the 1 piece inside it ${ISLANDS}; the hole of \`c1\` stays out`);
    }
  });

  it("leaves the region's other hole a hole", () => {
    const { ops } = plate([circle([10, 10], 3)]);
    parameter(ops, "X", 38);
    expectBody(ops, (800 - holeInside(2) - 9 * PI) * 10, `using the 1 piece inside it ${ISLANDS}; the hole of \`c1\` stays out`);
  });

  it("keeps out a hole that grows over all but a sliver of the region", () => {
    const ops = session();
    run(ops, "sketch.create", { plane: "XY", name: "S1" });
    run(ops, "sketch.circle.center", { center: [0, 0], radius: 10 });
    const hole = run(ops, "sketch.circle.center", { center: [0.015, 0.0005], radius: 5 }).feature!;
    run(ops, "sketch.finish", {});
    run(ops, "solid.extrude", { distance: 10, profiles: [{ point: [-8, 0] }], name: "E1" });
    must(ops.amend(hole, { radius: 10 }, meta(ops, "as large as the region")));
    // Two circles of one radius r, d apart: what one leaves of the other is 2 d r wide and high, but for terms in d cubed.
    expectBody(ops, 2 * Math.hypot(0.015, 0.0005) * 10 * 10, "stays out");
  });

  it("keeps both halves of the region when a line cuts it, and its notch", () => {
    const { ops } = plate();
    edit(ops, [["sketch.line", { points: [[20, 0], [20, 20]] }]]);
    expectBody(ops, (800 - holeInside(10)) * 10, `using the 2 pieces inside it ${ISLANDS}`);
    expect(extrude(ops).warning).not.toContain("stays out");
    parameter(ops, "X", 38);
    expectBody(ops, (800 - holeInside(2)) * 10, `using the 2 pieces inside it ${ISLANDS}; the hole of \`c1\` stays out`);
  });

  it("keeps a hole of two overlapping circles out, together and apart", () => {
    const ops = session();
    parameter(ops, "X", 30);
    parameter(ops, "X2", 30);
    const step = build(ops, [rectangle([0, 0], [40, 20]), circle([30, 7], 5), circle([30, 13], 5), ...placed("c1.center", "X", "7 mm"), ...placed("c2.center", "X2", "13 mm")], { distance: 10, profiles: [{ point: [10, 10] }] });
    expect(picksOf(ops, step)).toMatchObject([{ holes: [["c1", "c2"]] }]);
    const says = `using the 1 piece inside it ${ISLANDS}; the hole of \`c1\`, \`c2\` stays out`;
    parameter(ops, "X", 40);
    expectBody(ops, (800 - 37.5 * PI) * 10, says);
    parameter(ops, "X2", 40);
    // Two discs of radius 5, 6 apart, share 50 acos(0.6) - 24.
    expectBody(ops, (800 - (25 * PI - (50 * Math.acos(0.6) - 24) / 2)) * 10, says);
  });

  it("fails a step saved without the holes, as before, and an outline that is gone", () => {
    const { ops, step } = plate();
    parameter(ops, "X", 38);
    const older = withPicks(ops, step, ({ curves }) => ({ curves }));
    expect(extrude(older)).toMatchObject({ status: "failed", error: expect.stringContaining("no profile is bounded by exactly l1,l2,l3,l4") });
    // A hole recorded with a curve of the outline is no hole of it.
    expect(total(withPicks(ops, step, (p) => ({ ...p, holes: [["c1", "l2"]] })))).toBeCloseTo(8000, 2);
    edit(ops, [["sketch.delete", { entities: ["l1", "l2", "l3", "l4"] }], rectangle([0, 0], [50, 20])]);
    expect(extrude(ops)).toMatchObject({ status: "failed", error: expect.stringContaining("no profile is bounded by exactly") });
  });

  it("keeps the region through an edit that sends its outline back, and drops it for another pick", () => {
    const { ops, step } = plate();
    parameter(ops, "X", 38);
    // Edit Extrude's OK sends the outline it was shown.
    const shown = ops.foldedSteps().find((s) => s.stepId === step)!.picks!;
    expect(shown).toEqual([{ curves: ["l1", "l2", "l3", "l4"] }]);
    must(ops.amend(step, { distance: 5, profiles: shown }, meta(ops, "thinner")));
    expectBody(ops, (800 - holeInside(2)) * 5, "the hole of `c1` stays out");
    must(ops.amend(step, { profiles: [{ point: [39, 10] }] }, meta(ops, "the hole's part of the plate")));
    expectBody(ops, holeInside(2) * 5, null);
    // The record is not a caller's to give.
    expect(ops.execute("solid.extrude", { sketch: "S1", distance: 1, profiles: [{ curves: ["l1", "l2", "l3", "l4"], holes: [] }] } as never, meta(ops, "a record"))).toMatchObject({ ok: false, error: { code: "BadParams" } });
  });

  it("works for the other commands that build from a region", () => {
    for (const [id, more] of [["solid.revolve", { axis: "Y" }], ["surface.extrude", { distance: 10 }], ["surface.patch", {}]] as const) {
      const ops = session();
      parameter(ops, "X", 30);
      const sketch = run(ops, "sketch.create", { plane: "XY", name: "S1" }).feature!;
      for (const [c, p] of [rectangle([0, 0], [40, 20]), circle([30, 10], 4), ...placed("c1.center", "X", "10 mm")]) run(ops, c, p);
      run(ops, "sketch.finish", {});
      const step = run(ops, id, { sketch, profiles: [{ point: [10, 10] }], ...more }).feature!;
      parameter(ops, "X", 38);
      const now = ops.getState().steps.find((s) => s.stepId === step)!;
      expect([id, now.status, now.error]).toEqual([id, "ok", undefined]);
      expect(now.warning).toContain("the hole of `c1` stays out");
    }
  });
});

/** A plate 40 x 20 x 5 whose near side is 10 mm from the centre of a circle of radius r; `picks` taken while r is 8. */
function besideCircle(picks: unknown[] = [{ point: [30, 0] }]) {
  const ops = session();
  parameter(ops, "r", 8);
  const step = build(ops, [rectangle([10, -10], [50, 10]), circle([0, 0], 8), ["sketch.dimension", { entities: ["c1"], type: "diameter", value: "2 * r" }]], { distance: 5, profiles: picks });
  return { ops, step };
}
const onPlate = (r: number) => (r <= 10 ? 0 : r * r * Math.acos(10 / r) - 10 * Math.sqrt(r * r - 100));

describe("a circle beside a picked region that grows into it (#41529)", () => {
  it("cuts a notch, whatever the way there", () => {
    const { ops, step } = besideCircle();
    expect(picksOf(ops, step)).toEqual([{ curves: ["l1", "l2", "l3", "l4"], holes: [], beside: [["c1"]] }]);
    for (const r of [12, 14, 8, 14]) {
      parameter(ops, "r", r);
      expectBody(ops, (800 - onPlate(r)) * 5, r === 8 ? null : `using the 1 piece inside it ${ISLANDS}; what is inside \`c1\` stays out`);
    }
    parameter(ops, "r", 20);
    expectBody(ops, (800 - (10 * Math.sqrt(300) + (200 * PI) / 3 - 200)) * 5, "what is inside `c1` stays out");
    // The whole plate inside the circle: its outline is whole again.
    parameter(ops, "r", 60);
    expectBody(ops, 4000, null);
  });

  it("keeps both pieces of a line drawn later", () => {
    const { ops } = besideCircle();
    edit(ops, [["sketch.line", { points: [[30, -10], [30, 10]] }]]);
    expectBody(ops, 4000, `using the 2 pieces inside it ${ISLANDS}`);
    parameter(ops, "r", 14);
    expectBody(ops, (800 - onPlate(14)) * 5, `using the 2 pieces inside it ${ISLANDS}; what is inside \`c1\` stays out`);
  });

  it("keeps what they share where the circle is picked too", () => {
    for (const picks of [[{ point: [30, 0] }, { point: [0, 0] }], [{ curves: ["l1", "l2", "l3", "l4"] }, { point: [0, 0] }]]) {
      const { ops } = besideCircle(picks);
      parameter(ops, "r", 14);
      expect(extrude(ops).status).toBe("ok");
      expect(Math.abs(total(ops) - (800 + 196 * PI - onPlate(14)) * 5)).toBeLessThan(0.01);
    }
  });
});
