// What a refused constraint or dimension says is in its way (src/sketch/refusal.ts), through PilotCadOps as an agent
// calls it: the sketches and the wording of upstream's sketch_constraints_tests.rs (#36218, #36223).

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import type { ConstraintKind } from "../src/sketch/model.js";
import { kernel, meta, must, refused, solver } from "./support.js";

function open(): PilotCadOps {
  const ops = new PilotCadOps(kernel, solver);
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
  return ops;
}

const line = (ops: PilotCadOps, ...points: [number, number][]) => must(ops.sketch.line({ points, infer: false }, meta(ops, "a line")));
const idOf = (ops: PilotCadOps, kind: ConstraintKind["kind"]) => ops.sketches().at(-1)!.constraints.find((k) => k.kind.kind === kind)!.id;

describe("a refusal names the fixed curves in the way", () => {
  it("over_constrain_message_names_the_fixed_lines_in_the_way", () => {
    const ops = open();
    line(ops, [5, 5], [25, 5]);
    line(ops, [5, 15], [25, 15]);
    line(ops, [50, 5], [60, 15]);
    must(ops.sketch.constraintFix({ entities: ["l1", "l2", "l3"], fixed: true }, meta(ops, "all three fixed")));
    const before = ops.getState().revision;
    const apart = () => ops.sketch.dimension({ entities: ["l1.start", "l2.start"], value: 30 }, meta(ops, "30 apart"));
    const e = refused(apart(), "BadParams").what;
    expect(e).toContain("would over-constrain the sketch");
    // The dimension needs one of the two to move; the third line has nothing to do with it.
    expect(e).toContain("; `l1` (a line) and `l2` (a line) are fixed, so they cannot move: Fix/Unfix releases them");
    expect(e).not.toContain("`l3`");
    expect(ops.getState().revision).toBe(before);
    // Released, the dimension is taken.
    must(ops.sketch.constraintFix({ entities: ["l2"], fixed: false }, meta(ops, "the second let go")));
    must(apart());
  });

  it("names one fixed line, or the fixed point of a line that is not held whole", () => {
    const refusal = (fixed: string) => {
      const ops = open();
      line(ops, [5, 5], [25, 5]);
      must(ops.sketch.constraintFix({ entity: "l1" }, meta(ops, "the line fixed")));
      line(ops, [5, 15], [25, 15]);
      must(ops.sketch.constraintFix({ entity: fixed }, meta(ops, "the other too")));
      return refused(ops.sketch.dimension({ entities: ["l1.start", "l2.start"], value: 30 }, meta(ops, "30 apart")), "BadParams").what;
    };
    expect(refusal("l2.start")).toContain("; `l1` (a line) and `l2.start` (a point) are fixed, so they cannot move");
    const ops = open();
    line(ops, [5, 5], [25, 5]);
    must(ops.sketch.constraintFix({ entity: "l1" }, meta(ops, "the line fixed")));
    expect(refused(ops.sketch.dimension({ entities: ["l1"], value: 30 }, meta(ops, "30 long")), "BadParams").what).toContain("; `l1` (a line) is fixed, so it cannot move: Fix/Unfix releases it");
  });
});

describe("a refusal names what the conflict needs, and no more", () => {
  // Value: protects=the constraints a refusal names are each needed for the conflict, and all of them are named;
  // fails_when=the solver's own names are passed on (they leave out what holds the sketch elsewhere, a Fix always, and
  // may take in others); why_new=step KS3, the solver changed; seam=inTheWay; no_claim=a sketch of more than 64 constraints,
  // which keeps the solver's names.
  it("names both lengths and the Fix a third one conflicts with, not what holds another line", () => {
    const ops = open();
    line(ops, [10, 10], [50, 10], [90, 10]);
    line(ops, [10, 60], [50, 60]);
    must(ops.sketch.constraintHorizontalVertical({ line: "l3" }, meta(ops, "level, and nothing to do with it")));
    must(ops.sketch.constraintCollinear({ a: "l1", b: "l2" }, meta(ops, "on one line")));
    const along = [["l1.start", "l1.end"], ["l2.start", "l2.end"]].map((entities) => must(ops.sketch.dimension({ entities, type: "horizontal", value: 40 }, meta(ops, "40 along x"))).created!.dimensions[0]!);
    const what = refused(ops.sketch.dimension({ entities: ["l1.start", "l2.end"], type: "horizontal", value: 90 }, meta(ops, "90 in all")), "BadParams").what;
    expect(what).toContain(`(it conflicts with ${along.join(", ")})`);
    expect(what).not.toContain(idOf(ops, "horizontal"));
  });
});

describe("a_refused_collinear_says_why_in_plain_words_and_names_the_constraints", () => {
  const corner = () => {
    const ops = open();
    line(ops, [10, 10], [50, 10], [50, 30]);
    return ops;
  };
  const collinear = (ops: PilotCadOps) => ops.sketch.constraintCollinear({ a: "l1", b: "l2" }, meta(ops, "on one line"));
  const refusal = (ops: PilotCadOps) => {
    const before = ops.getState().revision;
    const e = refused(collinear(ops), "BadParams").what;
    expect(ops.getState().revision).toBe(before);
    return e;
  };

  it("one horizontal, one vertical, joined at a corner", () => {
    const ops = corner();
    must(ops.sketch.constraintHorizontalVertical({ line: "l1" }, meta(ops, "level")));
    must(ops.sketch.constraintHorizontalVertical({ line: "l2" }, meta(ops, "upright")));
    expect(refusal(ops)).toContain(
      `that conflicts with the sketch: \`l1\` and \`l2\` cannot lie on one line while \`l1\` is horizontal, \`l2\` is vertical and they meet at a corner; it conflicts with ${idOf(ops, "horizontal")} (Horizontal on \`l1\`), ${idOf(ops, "vertical")} (Vertical on \`l2\`)`,
    );
  });

  it("held square to each other", () => {
    const ops = corner();
    must(ops.sketch.constraintPerpendicular({ a: "l1", b: "l2" }, meta(ops, "square")));
    const e = refusal(ops);
    expect(e).toContain("cannot lie on one line while `l1` and `l2` are perpendicular and they meet at a corner");
    expect(e).toContain(`it conflicts with ${idOf(ops, "perpendicular")} (Perpendicular on \`l1\` and \`l2\`)`);
  });

  it("parallel lines a dimension keeps apart", () => {
    const ops = open();
    line(ops, [10, 10], [50, 10]);
    line(ops, [10, 15], [50, 15]);
    must(ops.sketch.constraintParallel({ a: "l1", b: "l2" }, meta(ops, "parallel")));
    must(ops.sketch.dimension({ entities: ["l2.start", "l1"], value: 5 }, meta(ops, "5 apart")));
    const e = refusal(ops);
    expect(e).toContain("the distance from `l2.start` to `l1` is dimensioned");
    expect(e).toContain(`${idOf(ops, "point_line_distance")} (Distance on `);
  });

  it("without a constraint in the way the corner opens out", () => {
    must(collinear(corner()));
  });
});
