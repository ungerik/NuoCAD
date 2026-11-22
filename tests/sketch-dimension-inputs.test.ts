// sketch.dimension's inputs as upstream reads them (crates/engine/src/cmd/sketch.rs dimension_result at 578451de, lines
// 3686-3692: `orientation` with type auto or distance, the aliases distance_x and distance_y, and type offset) and what it
// refuses, called through PilotCadOps as an agent would. Expected values are upstream's tests where it has them (cited).

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import { kernel, meta, must, refused, solver } from "./support.js";

function open(): PilotCadOps {
  const ops = new PilotCadOps(kernel, solver);
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
  return ops;
}

const view = (ops: PilotCadOps) => ops.sketches().at(-1)!;
const at = (ops: PilotCadOps, id: string): readonly [number, number] => view(ops).points.find((p) => p.id === id)!.pos;
const last = (ops: PilotCadOps) => view(ops).constraints.at(-1)!;
/** A line's end point's position. */
function end(ops: PilotCadOps, line: string, role: "start" | "end"): readonly [number, number] {
  const c = view(ops).curves.find((x) => x.id === line);
  if (c?.type !== "line") throw new Error(`${line} is no line`);
  return at(ops, c[role]);
}

describe("sketch.dimension's orientation and type offset (sketch.rs:3686-3692)", () => {
  /** Upstream offset_lines (sketch_constraints_tests.rs): a fixed base line, a short slider beside its end, the slider
   *  horizontal (vertical) and 5 long, 10 from the base across it. */
  const offsetLines = (vertical: boolean): PilotCadOps => {
    const ops = open();
    must(ops.sketch.line({ points: vertical ? [[0, 0], [0, 40]] : [[0, 0], [40, 0]], infer: false }, meta(ops, "the base")));
    must(ops.sketch.constraintFix({ entity: "l1" }, meta(ops, "hold the base")));
    must(ops.sketch.line({ points: vertical ? [[10, 43], [10, 48]] : [[43, 10], [48, 10]], infer: false, connect: false }, meta(ops, "the slider")));
    must(ops.sketch.constraintHorizontalVertical({ line: "l2", mode: vertical ? "vertical" : "horizontal" }, meta(ops, "level")));
    must(ops.sketch.dimension({ entities: ["l2"], value: 5 }, meta(ops, "its length")));
    must(ops.sketch.dimension({ entities: ["l1.end", "l2.start"], type: vertical ? "horizontal" : "vertical", value: 10 }, meta(ops, "10 across")));
    return ops;
  };

  // Value: protects=a distance measured along an axis by `orientation` (with type auto or distance) or by the aliases
  // distance_x / distance_y, as upstream component_dimensions_beside_a_perpendicular_dimension_solve; fails_when=the key
  // is refused or ignored (an aligned distance would leave the slider free to swing); why_new=the oracle cases sent it
  // through a rewrite (translate.ts DIALECT); seam=sketchops dimension's type mapping; no_claim=3D sketches (distance_z).
  it("measures along an axis by orientation or distance_x / distance_y (component_dimensions_beside_a_perpendicular_dimension_solve)", () => {
    for (const vertical of [false, true]) {
      const forms = vertical
        ? [{ type: "vertical" }, { type: "distance_y" }, { orientation: "vertical" }, { type: "distance", orientation: "vertical" }]
        : [{ type: "horizontal" }, { type: "distance_x" }, { orientation: "horizontal" }, { type: "auto", orientation: "horizontal" }];
      for (const form of forms) {
        for (const value of [0, 0.5, 1]) {
          const ops = offsetLines(vertical);
          must(ops.sketch.dimension({ entities: ["l1.end", "l2.start"], ...form, value } as never, meta(ops, "along the axis")));
          expect(view(ops).report.dof, `${JSON.stringify(form)} ${value}`).toBe(0);
          expect(last(ops).kind.kind).toBe(vertical ? "distance_y" : "distance_x");
          const a = end(ops, "l1", "end"), b = end(ops, "l2", "start");
          const d = [b[0] - a[0], b[1] - a[1]];
          expect(Math.abs(Math.abs(vertical ? d[1]! : d[0]!) - value)).toBeLessThan(1e-6);
          expect(Math.abs(Math.abs(vertical ? d[0]! : d[1]!) - 10)).toBeLessThan(1e-6);
        }
      }
    }
  });

  // Value: protects=orientation applies to type auto and distance only (upstream's match arms), `aligned` is the distance
  // between the points, and type offset is a distance (a point to a line, or two points); fails_when=orientation turns a
  // length into an axis distance, or offset is refused; why_new=the recipes send `aligned` and `offset`; seam=same;
  // no_claim=none.
  it("reads aligned as the distance, ignores orientation beside other types, and takes type offset", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [30, 40]], infer: false }, meta(ops, "a slanted line")));
    must(ops.sketch.point({ point: [50, 0] }, meta(ops, "a point")));
    must(ops.sketch.dimension({ entities: ["l1.start", "l1.end"], orientation: "aligned", driven: true } as never, meta(ops, "aligned")));
    expect(last(ops).kind).toMatchObject({ kind: "distance", value: 50 });
    must(ops.sketch.dimension({ entities: ["l1"], type: "length", orientation: "horizontal", driven: true } as never, meta(ops, "a length")));
    expect(last(ops).kind).toMatchObject({ kind: "length", value: 50 });
    must(ops.sketch.dimension({ entities: ["p1", "l1"], type: "offset", driven: true } as never, meta(ops, "the point from the line")));
    expect(last(ops).kind).toMatchObject({ kind: "point_line_distance", value: 40 });
    must(ops.sketch.dimension({ entities: ["l1.start", "p1"], type: "offset", driven: true } as never, meta(ops, "two points")));
    expect(last(ops).kind).toMatchObject({ kind: "distance", value: 50 });
  });

  // Value: protects=an orientation NuoCAD does not know is refused by name, not silently measured another way;
  // fails_when=a typo measures the distance; why_new=the new key; seam=cadops paramsError; no_claim=upstream ignores
  // unknown text (a deviation, as for `type`).
  it("refuses an orientation it does not know", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [30, 40]], infer: false }, meta(ops, "a slanted line")));
    const e = refused(ops.sketch.dimension({ entities: ["l1.start", "l1.end"], orientation: "diagonal" } as never, meta(ops, "a typo")), "BadParams");
    expect(e.what).toContain("orientation");
  });
});

describe("what sketch.dimension refuses, named as it is", () => {
  /** A line, a circle, an ellipse without axes, a fit point spline and a lone point. */
  const mixed = () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, -30], [40, -30]], infer: false }, meta(ops, "a line")));
    must(ops.sketch.circleCenter({ center: [50, 50], radius: 5 }, meta(ops, "a circle")));
    must(ops.sketch.ellipse({ center: [20, 5], major: [28, 10], minor_radius: 4, axes: false }, meta(ops, "an ellipse")));
    must(ops.sketch.splineFitPoint({ points: [[0, 40], [10, 50], [20, 40], [30, 55]] }, meta(ops, "a spline")));
    const pt = must(ops.sketch.point({ point: [100, 100] }, meta(ops, "a point"))).created!.points[0]!;
    const id = (type: string) => view(ops).curves.find((c) => c.type === type)!.id;
    return { ops, line: id("line"), circle: id("circle"), ellipse: id("ellipse"), spline: id("spline"), pt };
  };

  // Value: protects=a line, circle or point with an ellipse or a spline is refused as upstream refuses it ("cannot
  // dimension that combination of entities", the last arm of sketch.rs dimension_result), naming the pair, not as a
  // line-to-circle distance (ported with #23) or as "a point dimensions to a line"; fails_when=either old message comes
  // back; why_new=the 2026-11-21 review found both; seam=sketchops dimension; no_claim=dimensions of the ellipse or spline
  // alone.
  it("refuses a line, circle or point with an ellipse or spline by upstream's words, naming the pair", () => {
    const { ops, line, circle, ellipse, spline, pt } = mixed();
    const cases: [string, string, string][] = [
      [line, ellipse, "a line and an ellipse"],
      [circle, ellipse, "a circle and an ellipse"],
      [line, spline, "a line and a spline"],
      [spline, circle, "a spline and a circle"],
      [pt, ellipse, "a point and an ellipse"],
      [spline, pt, "a spline and a point"],
    ];
    for (const [a, b, pair] of cases) {
      const e = refused(ops.sketch.dimension({ entities: [a, b] }, meta(ops, `${a} to ${b}`)), "BadParams");
      expect(e.what, `${a} ${b}`).toContain(`cannot dimension that combination of entities: ${pair}`);
      expect(e.what).not.toMatch(/not ported|dimensions to a line/);
    }
  });

  // Value: protects=a line or point and a circle with a type that does not measure to an edge say which types do;
  // fails_when=the refusal says line-to-circle distances are not ported, or that a point only dimensions to a line;
  // why_new=same review; seam=same; no_claim=upstream, which measures to the edge whatever the type (NuoCAD refuses).
  it("says which types a line or point and a circle take", () => {
    const { ops, line, circle, pt } = mixed();
    for (const entities of [[line, circle], [pt, circle]]) {
      const e = refused(ops.sketch.dimension({ entities, type: "horizontal" }, meta(ops, "along x")), "BadParams");
      expect(e.what).toContain("type horizontal does not apply");
      expect(e.what).not.toMatch(/not ported|dimensions to a line/);
    }
  });
});
