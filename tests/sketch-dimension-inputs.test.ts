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

  // Value: protects=both inputs read as upstream reads them: ASCII case ignored, an orientation it does not know
  // ignored, a type it does not know measured as auto measures the entities (sketch.rs dimension_result's `match`
  // falls through), and upstream's types NuoCAD has not ported refused by name rather than measured another way;
  // fails_when=a NuoCAD-only refusal comes back, or sweep measures a distance; why_new=the owner's 2026-11-22 decision to
  // follow upstream; seam=cadops paramsError and sketchops dimensionType; no_claim=the four unported types themselves.
  it("reads type and orientation as upstream does", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [30, 40]], infer: false }, meta(ops, "a slanted line")));
    must(ops.sketch.dimension({ entities: ["l1.start", "l1.end"], orientation: "diagonal" } as never, meta(ops, "an orientation it does not know")));
    expect(last(ops).kind).toMatchObject({ kind: "distance", value: 50 });
    must(ops.sketch.dimension({ entities: ["l1.start", "l1.end"], type: "Distance", orientation: "Horizontal" } as never, meta(ops, "upper case")));
    expect(last(ops).kind).toMatchObject({ kind: "distance_x", value: 30 });
    must(ops.sketch.dimension({ entities: ["l1"], type: "chord", driven: true } as never, meta(ops, "a type it does not know")));
    expect(last(ops).kind).toMatchObject({ kind: "length", value: 50 });
    for (const type of ["sweep", "overall_length", "major", "minor"]) {
      const e = refused(ops.sketch.dimension({ entities: ["l1"], type } as never, meta(ops, type)), "BadParams");
      expect(e.what, type).toContain(`dimension type ${type} is not ported`);
    }
  });

  // Value: protects=upstream's `arclength` spelling (any case) dimensions an arc's length, and a slot's two caps measure
  // centre to centre with type auto or distance, and along x with horizontal (082ddf5740; edgeDimension's slotCaps guard);
  // fails_when=arclength falls through to auto (a radius), or horizontal on caps gives the gap between their edges;
  // why_new=neither arm had a test; seam=none.
  it("reads arclength as an arc's length, and a slot's caps centre to centre, along x with horizontal", () => {
    const ops = open();
    must(ops.sketch.arcCenterPoint({ center: [0, 0], start: [10, 0], end: [0, 10] }, meta(ops, "a quarter arc")));
    for (const type of ["arclength", "ArcLength"]) {
      must(ops.sketch.dimension({ entities: ["a1"], type, driven: true } as never, meta(ops, type)));
      expect(last(ops).kind, type).toMatchObject({ kind: "arc_length", curve: "a1" });
      expect((last(ops).kind as { value: number }).value).toBeCloseTo((Math.PI / 2) * 10, 9);
    }
    const slot = open();
    must(slot.sketch.slotCenterToCenter({ p0: [0, 0], p1: [20, 10], width: 4 }, meta(slot, "a slot")));
    const caps = view(slot).curves.filter((c) => c.type === "arc").map((c) => c.id);
    expect(caps).toHaveLength(2);
    for (const type of ["auto", "distance"]) {
      must(slot.sketch.dimension({ entities: caps, type, driven: true } as never, meta(slot, type)));
      expect(last(slot).kind, type).toMatchObject({ kind: "distance" });
      expect((last(slot).kind as { value: number }).value).toBeCloseTo(Math.hypot(20, 10), 9);
    }
    // Horizontal: the centres' distance along x (upstream a_slots_caps_dimension_along_x_or_y, 082ddf5740).
    must(slot.sketch.dimension({ entities: caps, type: "horizontal", driven: true } as never, meta(slot, "horizontal")));
    expect(last(slot).kind).toMatchObject({ kind: "distance_x" });
    expect((last(slot).kind as { value: number }).value).toBeCloseTo(20, 9);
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

  // Value: protects=a line and a circle measure to the circle's edge whatever the type (a point and a circle along x or y
  // as horizontal or vertical says, since 3680647ea1), and a point at an arc's end its length, as upstream's arms for them
  // take no type (sketch.rs dimension_result: LineCircleDistance,
  // PointCircleDistance, ArcLength); fails_when=NuoCAD's refusal "type horizontal does not apply" comes back;
  // why_new=the owner's 2026-11-22 decision to follow upstream; seam=edgeDimension; no_claim=a slot's caps, which take
  // the centre distance with auto, distance, horizontal or vertical, as upstream's.
  it("measures a line or point to a circle's edge whatever the type, as upstream", () => {
    const { ops, line, circle, pt } = mixed();
    must(ops.sketch.dimension({ entities: [line, circle], type: "horizontal" }, meta(ops, "line to circle")));
    expect(last(ops).kind).toMatchObject({ kind: "line_circle_distance", value: 75 });
    // A point and a circle take horizontal or vertical since 3680647ea1: along y, 50 − 5.
    must(ops.sketch.dimension({ entities: [pt, circle], type: "vertical", driven: true }, meta(ops, "point to circle")));
    expect(last(ops).kind).toMatchObject({ kind: "point_circle_distance", axis: "vertical" });
    expect((last(ops).kind as { value: number }).value).toBeCloseTo(45, 9);
    must(ops.sketch.dimension({ entities: [pt, circle], type: "distance", driven: true }, meta(ops, "point to circle aligned")));
    expect((last(ops).kind as { value: number }).value).toBeCloseTo(Math.hypot(50, 50) - 5, 9);
    must(ops.sketch.arcCenterPoint({ center: [-50, 0], start: [-40, 0], end: [-50, 10] }, meta(ops, "a quarter arc")));
    const arc = view(ops).curves.find((c) => c.type === "arc")!.id;
    must(ops.sketch.dimension({ entities: [`${arc}.start`, arc], type: "distance" }, meta(ops, "its end and the arc")));
    expect(last(ops).kind.kind).toBe("arc_length");
    expect((last(ops).kind as { value: number }).value).toBeCloseTo((Math.PI / 2) * 10, 9);
  });
});
