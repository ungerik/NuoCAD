// solid.fillet's full round (upstream #36400, at 0b976da3): upstream's values of crates/engine/src/tests/blend_fit.rs and
// answers of its CLI at that commit for ends with holes, what it refuses, and how it follows an edit.

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import type { EntityRef } from "../src/log/document.js";
import { box, expectClose, kernel, meta, must, refused, reopened, solver } from "./support.js";

const newOps = () => new PilotCadOps(kernel, solver);
const volume = (ops: PilotCadOps, body = "Bar") => must(ops.inspect.measure({ body })).bodies[0]!.measures.volume_mm3!;
const rolesOf = (ops: PilotCadOps, step: string) => ops.getState().steps.find((s) => s.stepId === step)!.topology!.faces.map((f) => f.role).sort();
const full = (ops: PilotCadOps, faces: EntityRef[]) => ops.solid.fillet({ type: "full_round", faces }, meta(ops, "round the end"));

/** A bar 40 long and `width` wide on XY, 10 high: `sides` names its long sides, `end` the end at x = 40. */
function bar(width = 6) {
  const ops = newOps();
  const { rect, extrude } = box(ops, { p1: [40, width], distance: 10, name: "Bar" });
  const at = (role: string) => ({ step: extrude.feature, role });
  return { ops, step: extrude.feature, rect: rect.feature, faces: [at("side:l1"), at("side:l2"), at("side:l3")], top: at("top") };
}

/** What a full round leaves of a bar 40 long, `width` wide and 10 high: two square corners less than all, each less its quarter circle. */
const rounded = (width: number) => (40 * width - 2 * (1 - Math.PI / 4) * (width / 2) ** 2) * 10;

/** A closed outline on XY extruded 10 high into Bar; its extrude. */
function prism(ops: PilotCadOps, points: [number, number][]): string {
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
  must(ops.sketch.line({ points, closed: true }, meta(ops, "the outline")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  return must(ops.solid.extrude({ distance: 10, name: "Bar" }, meta(ops, "thickness"))).feature;
}

/** A round hole through Bar, its circle on `plane` at `center`. */
function drill(ops: PilotCadOps, plane: "XY" | "XZ", center: [number, number], radius: number): void {
  must(ops.sketch.create({ plane }, meta(ops, "a sketch")));
  must(ops.sketch.circleCenter({ center, radius }, meta(ops, "the hole")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  must(ops.solid.extrude({ distance: 60, extent: "symmetric", operation: "cut", targets: ["Bar"] }, meta(ops, "cut it")));
}

describe("solid.fillet type full_round", () => {
  it("rounds the end by half the distance between the sides, which it follows", () => {
    const { ops, faces, rect } = bar();
    const made = must(full(ops, faces));
    expect(made.evaluation.status).toBe("ok");
    expect(made.radius_applied).toBe(3);
    expect(made.changed_bodies).toEqual(["Bar"]);
    expectClose(volume(ops), rounded(6), 1e-9);
    // The round is named after the end it took the place of; the other faces keep their names.
    expect(rolesOf(ops, made.feature)).toEqual([`${made.feature}:blend(side:l2)`, "bottom", "side:l1", "side:l3", "side:l4", "top"].sort());

    must(ops.amend(rect, { p1: [40, 8] }, meta(ops, "a wider bar")));
    expectClose(volume(ops), rounded(8), 1e-9);
    expect(ops.getState().steps.find((s) => s.stepId === made.feature)!.radiusApplied).toBeCloseTo(4, 12);
    must(ops.undo(meta(ops, "back")));
    expectClose(volume(ops), rounded(6), 1e-9);
    // A design opened from its log builds the same round.
    expectClose(volume(reopened(ops)), rounded(6), 1e-9);
  });

  it("is tangent to a sloping end, whichever side is named first", () => {
    // The sides are 6 apart: their middle plane x = 3 meets the end moved in by 3 at y = 15. Left are a 6 × 15 rectangle
    // and a half circle.
    for (const order of [[3, 2, 1], [1, 2, 3]]) {
      const ops = newOps();
      const step = prism(ops, [[0, 0], [6, 0], [6, 24], [0, 16]]);
      const sides = ["side:l4", "side:l3", "side:l2"];
      const named = order[0] === 3 ? sides : [...sides].reverse();
      const made = must(full(ops, named.map((role) => ({ step, role }))));
      expect(made.radius_applied).toBeCloseTo(3, 12);
      expectClose(volume(ops), (90 + 4.5 * Math.PI) * 10, 1e-9);
    }
  });

  it("keeps a hole beside it and one it runs over", () => {
    // Upstream's volumes, by its CLI at 0b976da3: a hole on the round's own axis, one off it, and one through both sides
    // where the round begins.
    for (const [plane, center, radius, expected] of [["XY", [37, 3], 1.5, 2290.68583470577], ["XY", [38.5, 3], 1, 2329.9557428756425], ["XZ", [37, -5], 1.5, 2319.6453791594745]] as const) {
      const { ops, faces } = bar();
      drill(ops, plane, [...center], radius);
      const made = must(full(ops, faces));
      expectClose(volume(ops), expected, 1e-6);
      expect(rolesOf(ops, made.feature)).toHaveLength(7);
    }
  });

  it("is refused where a side ends before the round reaches it, and on the walls of a slot", () => {
    const what = "must replace the whole end and leave both sides";
    // A side 2 mm deep beside a round of 3, one just 3 deep, and one with a notch where the round begins.
    for (const [points, side, end, far] of [
      [[[0, -5], [38, -5], [38, 0], [40, 0], [40, 6], [0, 6]], 3, 4, 5],
      [[[0, -5], [37, -5], [37, 0], [40, 0], [40, 6], [0, 6]], 3, 4, 5],
      [[[0, 0], [36, 0], [36, 1], [38, 1], [38, 0], [40, 0], [40, 6], [0, 6]], 5, 6, 7],
      [[[0, -5], [20, -5], [20, 0], [10, 0], [10, 6], [20, 6], [20, 11], [0, 11]], 3, 4, 5],
    ] as [[number, number][], number, number, number][]) {
      const ops = newOps();
      const step = prism(ops, points);
      const before = ops.getState().revision;
      const error = refused(full(ops, [side, end, far].map((k) => ({ step, role: `side:l${k}` }))), "BadParams");
      expect(error.what).toContain(what);
      expect(ops.getState().revision).toBe(before);
    }
  });

  it("refuses other faces and any size without changing the bar", () => {
    const { ops, faces, top } = bar();
    const [side, end, far] = faces as [EntityRef, EntityRef, EntityRef];
    for (const params of [
      { type: "full_round", faces: [side, end] },
      { type: "full_round", faces: [side, end, side] },
      { type: "full_round", faces: [side, end, top] },
      { type: "full_round", faces, radius: 3 },
      { type: "full_round", faces, edges: [{ step: end.step, role: "side:l1|side:l2" }] },
      { type: "full_round", faces, fit: "reduce" },
      { edges: [{ step: end.step, role: "side:l1|side:l2" }], radius: 1, faces },
      { type: "chord", edges: [{ step: end.step, role: "side:l1|side:l2" }], radius: 1 },
    ]) {
      const r = ops.solid.fillet(params as never, meta(ops, "refused"));
      expect(r.ok, JSON.stringify(params)).toBe(false);
      expect(ops.getState().steps.filter((s) => s.command === "solid.fillet")).toHaveLength(0);
      expectClose(volume(ops), 2400);
    }
    const sized = refused(ops.solid.fillet({ type: "full_round", faces, radius: 3 } as never, meta(ops, "refused")), "BadParams");
    expect(sized.what).toContain("a full round takes three faces and sets its own radius. Omit `radius`");
  });

  it("changes from a round of its edges and back in an edit, and takes other faces", () => {
    const { ops, faces, step } = bar();
    const edges = ["side:l1|side:l2", "side:l2|side:l3"].map((role) => ({ step, role }));
    const fillet = must(ops.solid.fillet({ edges, radius: 1 }, meta(ops, "two edges"))).feature;
    const plain = volume(ops);
    must(ops.amend(fillet, { type: "full_round", faces, edges: null, radius: null }, meta(ops, "a full round")));
    expectClose(volume(ops), rounded(6), 1e-9);
    // The other end.
    must(ops.amend(fillet, { faces: ["side:l1", "side:l4", "side:l3"].map((role) => ({ step, role })) }, meta(ops, "the other end")));
    expectClose(volume(ops), rounded(6), 1e-9);
    expect(rolesOf(ops, fillet)).toContain(`${fillet}:blend(side:l4)`);
    must(ops.amend(fillet, { type: null, faces: null, edges, radius: 1 }, meta(ops, "two edges again")));
    expectClose(volume(ops), plain, 1e-9);
    // An edit that cannot build is refused and keeps the step.
    expect(ops.amend(fillet, { type: "full_round", edges: null, radius: null, faces: [faces[0]!, faces[1]!, { step, role: "top" }] }, meta(ops, "refused")).ok).toBe(false);
    expectClose(volume(ops), plain, 1e-9);
  });

});
