// sketch.dimension's inputs as upstream reads them (crates/engine/src/cmd/sketch.rs dimension_result at 578451de, lines
// 3686-3692: `orientation` with type auto or distance, the aliases distance_x and distance_y, and type offset) and what it
// refuses, called through PilotCadOps as an agent would. Expected values are upstream's tests where it has them (cited).

import Ajv2020 from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import { evaluateField } from "../src/ops/exprFields.js";
import { describeCommand } from "../src/runtime/commands.js";
import { canonical } from "../src/util/json.js";
import { box, kernel, meta, must, refused, reopened, solver } from "./support.js";

function open(): PilotCadOps {
  const ops = new PilotCadOps(kernel, solver);
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
  return ops;
}

const view = (ops: PilotCadOps) => ops.sketches().at(-1)!;
const at = (ops: PilotCadOps, id: string): readonly [number, number] => view(ops).points.find((p) => p.id === id)!.pos;
const last = (ops: PilotCadOps) => view(ops).constraints.at(-1)!;
/** `ops` as a design saved before 2026-12-24 opens: its decisions lack `mark`, which was not recorded then. */
function savedBefore(ops: PilotCadOps, mark: "flipAnew" | "signedAngle" | "sideAt"): PilotCadOps {
  return reopened(ops, {
    edit: (text) => {
      expect(text).toContain(`"${mark}":`);
      return text.replaceAll(new RegExp(`"${mark}":\\w+,|,"${mark}":\\w+`, "g"), "");
    },
  });
}
/** `ops` as a design opens whose dimensions were saved with `words` as they were typed. */
function savedWith(ops: PilotCadOps, words: { readonly type?: string; readonly orientation?: string }): PilotCadOps {
  return reopened(ops, { entries: ops.entries().map((e) => (e.entry.kind === "op" && e.entry.command === "sketch.dimension" ? { ...e, entry: { ...e.entry, params: { ...e.entry.params, ...words } } } : e)) });
}
/** `ops` as a design opens whose last amend starts its free side at the size, as amends recorded it that PlaneGCS would
 *  have left on the wrong side (SketchDecision.placed); the solver there is now needs it for none of these. */
function savedPlaced(ops: PilotCadOps): PilotCadOps {
  const entries = structuredClone(ops.entries()) as ReturnType<PilotCadOps["entries"]>;
  (entries.at(-1)!.entry as unknown as { decided: { sketch: { placed?: true } } }).decided.sketch.placed = true;
  return reopened(ops, { entries });
}
/** A new line's middle as a dimension names it, the line held or free. */
function middle(ops: PilotCadOps, points: [number, number][], held: boolean): string {
  const line = must(ops.sketch.line({ points, infer: false }, meta(ops, "a line"))).created!.curves[0]!;
  if (held) must(ops.sketch.constraintFix({ entities: [line] }, meta(ops, "held")));
  return `mid:${line}`;
}
/** A line's end point's position. */
function end(ops: PilotCadOps, line: string, role: "start" | "end"): readonly [number, number] {
  const c = view(ops).curves.find((x) => x.id === line);
  if (c?.type !== "line") throw new Error(`${line} is no line`);
  return at(ops, c[role]);
}

/** The id of the point `ref` names: a point, or a line's end (`l1.end`). */
function resolved(ops: PilotCadOps, ref: string): string {
  const [line, role] = ref.split(".") as [string, "start" | "end"];
  const c = view(ops).curves.find((x) => x.id === line);
  return c?.type === "line" ? c[role] : ref;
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

  // Both inputs read with ASCII case ignored, as upstream reads them, and a word neither knows refused with the words
  // there are, upstream's types NuoCAD has not ported by name.
  it("reads type and orientation in any case, and refuses a word it does not know", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [30, 40]], infer: false }, meta(ops, "a slanted line")));
    must(ops.sketch.circleCenter({ center: [80, 0], radius: 5 }, meta(ops, "a circle")));
    const before = ops.getState().revision;
    expect(refused(ops.sketch.dimension({ entities: ["l1.start", "l1.end"], orientation: "diagonal" } as never, meta(ops, "an orientation it does not know")), "BadParams").what).toContain("/orientation must be one of horizontal, vertical, aligned");
    expect(refused(ops.sketch.dimension({ entities: ["c1"], type: "raduis", value: 20 } as never, meta(ops, "a type it does not know")), "BadParams").what).toContain("/type must be one of auto, distance");
    expect(ops.getState().revision).toBe(before);
    must(ops.sketch.dimension({ entities: ["l1.start", "l1.end"], type: "Distance", orientation: "Horizontal" } as never, meta(ops, "upper case")));
    expect(last(ops).kind).toMatchObject({ kind: "distance_x", value: 30 });
    for (const type of ["sweep", "overall_length", "major", "minor"]) {
      const e = refused(ops.sketch.dimension({ entities: ["l1"], type } as never, meta(ops, type)), "BadParams");
      expect(e.what, type).toContain(`dimension type ${type} is not ported`);
    }
  });

  // An expression typed for an angle is read in degrees whatever the case of `type`, as a number is, and the log
  // records the words in lower case.
  it("reads an angle's expression with the type in any case", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [20, 0]], infer: false }, meta(ops, "a line")));
    must(ops.sketch.line({ points: [[0, 0], [20, 15]], infer: false }, meta(ops, "a slanted one")));
    must(ops.sketch.dimension({ entities: ["l1", "l2"], type: "Angle", value: "45 deg" } as never, meta(ops, "their angle")));
    const kind = last(ops).kind as { kind: string; value: number };
    expect(kind.kind).toBe("angle");
    expect(kind.value).toBeCloseTo(Math.PI / 4, 9);
    expect(ops.foldedSteps().at(-1)!.params).toMatchObject({ type: "angle", value: "45 deg" });
    const auto = open();
    must(auto.sketch.line({ points: [[0, 0], [20, 0]], infer: false }, meta(auto, "a line")));
    must(auto.sketch.line({ points: [[0, 0], [20, 15]], infer: false }, meta(auto, "a slanted one")));
    must(auto.sketch.dimension({ entities: ["l1", "l2"], type: "Auto", value: "45 deg" } as never, meta(auto, "their angle, as they stand")));
    expect(last(auto).kind).toMatchObject({ kind: "angle" });
  });

  // An angle keeps the sign of its expression, as it does of a number and as upstream does (sketch_dimensioned_tests.rs
  // typed_line_angle_survives_quadrants_move_reopen_and_one_undo), through parameter changes, amends and opening again;
  // a design saved before opens as it was, until a new value is typed.
  it("keeps the sign of an angle's expression", () => {
    const slope = (ops: PilotCadOps, line = "l1") => {
      const [a, b] = [end(ops, line, "start"), end(ops, line, "end")];
      return (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
    };
    const slanted = (value: number | string) => {
      const ops = open();
      must(ops.execute("parameters.add", { name: "heading", expression: "-45 deg" }, meta(ops, "a heading")));
      must(ops.sketch.line({ points: [[0, 0], [20, 15]], infer: false }, meta(ops, "a line")));
      must(ops.sketch.line({ points: [[40, 0], [60, 9]], infer: false }, meta(ops, "another")));
      return { ops, d: must(ops.sketch.dimension({ entities: ["l1"], type: "angle", value }, meta(ops, "its angle"))).feature! };
    };
    for (const value of [-45, "-45 deg", "heading", "=heading", "-(45 deg)"]) expect(slope(slanted(value).ops), String(value)).toBeCloseTo(-45, 6);

    const { ops, d } = slanted("heading");
    for (const heading of [135, -135, 0, 90, -30]) {
      must(ops.execute("parameters.change", { name: "heading", expression: `${heading} deg` }, meta(ops, "turned")));
      expect(slope(ops), `${heading}`).toBeCloseTo(heading, 6);
      must(ops.amend(d, { text_at: [heading / 9, 5] }, meta(ops, "only the text")));
      expect(slope(ops), `${heading}, its text moved`).toBeCloseTo(heading, 6);
      expect(slope(reopened(ops)), `${heading}, opened again`).toBeCloseTo(heading, 6);
    }
    must(ops.amend(d, { value: 20 }, meta(ops, "a number")));
    must(ops.amend(d, { value: "heading * 2" }, meta(ops, "an expression again")));
    expect(slope(reopened(ops))).toBeCloseTo(-60, 6);
    // A distance in between, or before it was ever an angle, is no reason to lose the sign.
    const run = (x: PilotCadOps) => end(x, "l1", "end")[0] - end(x, "l1", "start")[0];
    must(ops.execute("parameters.add", { name: "n", expression: "-20", unit: "" }, meta(ops, "a plain number")));
    for (const value of ["n", "-20", -20]) {
      must(ops.amend(d, { type: "horizontal", value }, meta(ops, "along x")));
      expect(Math.abs(run(ops)), String(value)).toBeCloseTo(20, 6);
      must(ops.amend(d, { type: "angle" }, meta(ops, "an angle again")));
      expect(slope(ops), String(value)).toBeCloseTo(-20, 6);
      expect(slope(reopened(ops)), String(value)).toBeCloseTo(-20, 6);
    }

    // Saved before 2026-12-24: the decision does not say that the sign counts.
    const before = () => {
      const { ops } = slanted("-45 deg");
      const old = savedBefore(ops, "signedAngle");
      expect(slope(old)).toBeCloseTo(45, 6);
      const step = old.foldedSteps().find((s) => s.command === "sketch.dimension")!.stepId;
      return { old, amend: (change: Record<string, unknown>) => must(old.amend(step, change, meta(old, "amended"))) };
    };
    const same = before();
    for (const change of [{ text_at: [4, 5] }, { driven: true }, { driven: false }]) {
      same.amend(change);
      // As a reference it holds nothing, and the line lies as it was drawn.
      expect(slope(same.old), JSON.stringify(change)).toBeCloseTo("driven" in change && change.driven ? (Math.atan2(15, 20) * 180) / Math.PI : 45, 6);
    }
    same.amend({ value: "-30 deg" });
    expect(slope(same.old)).toBeCloseTo(-30, 6);
    // The angle of another line is a new one, whose expression says what it is.
    const other = before();
    other.amend({ entities: ["l2"] });
    expect(slope(other.old, "l2")).toBeCloseTo(-45, 6);
    expect(slope(reopened(other.old), "l2")).toBeCloseTo(-45, 6);

    // A reference measures, whatever sign its expression comes to.
    const between = open();
    must(between.execute("parameters.add", { name: "heading", expression: "45 deg" }, meta(between, "a heading")));
    for (const points of [[[0, 0], [20, 0]], [[0, 0], [20, 15]]] as [number, number][][]) must(between.sketch.line({ points, infer: false }, meta(between, "a line")));
    must(between.sketch.dimension({ entities: ["l1", "l2"], type: "angle", value: "-45 deg", driven: true }, meta(between, "a reference")));
    must(between.sketch.dimension({ entities: ["l1", "l2"], type: "angle", value: "heading", driven: true }, meta(between, "another")));
    must(between.execute("parameters.change", { name: "heading", expression: "-45 deg" }, meta(between, "turned")));
    for (const x of [between, reopened(between)]) {
      expect(x.getState().steps.map((q) => q.status)).toEqual(x.getState().steps.map(() => "ok"));
      expect(view(x).constraints.filter((c) => c.driven && c.kind.kind === "angle")).toHaveLength(2);
      expect(slope(x, "l2")).toBeCloseTo((Math.atan2(15, 20) * 180) / Math.PI, 6);
    }
  });

  // An amend reads `type` in any case, as the call does: moving an auto dimension's text picks its reading afresh, and
  // the type sent back in another case changes nothing (the point keeps its side, the sketch its scale).
  it("amends a dimension alike with the type in any case", () => {
    const amended = (made: string | undefined, change: Record<string, unknown>) => {
      const ops = open();
      must(ops.sketch.point({ point: [0, 0] }, meta(ops, "a point")));
      must(ops.sketch.point({ point: [20, 12] }, meta(ops, "another")));
      const [a, b] = ops.sketches().at(-1)!.points.slice(-2).map((p) => p.id) as [string, string];
      const d = must(ops.sketch.dimension({ entities: [a, b], ...(made ? { type: made } : {}), text_at: [10, 30], value: -20 } as never, meta(ops, "along x, turned over")));
      must(ops.amend(d.feature, change, meta(ops, "amended")));
      return { kind: last(ops).kind, points: ops.sketches().at(-1)!.points.map((p) => p.pos) };
    };
    const moved = { value: 15, text_at: [40, 6] };
    expect(amended("Auto", moved)).toEqual(amended("auto", moved));
    const resent = (type: string) => ({ type, value: 15, scale_about_origin: true });
    expect(amended(undefined, resent("Auto"))).toEqual(amended(undefined, resent("auto")));

    const scaled = open();
    must(scaled.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [10, 10] }, meta(scaled, "a square")));
    const w = must(scaled.sketch.dimension({ entities: ["l1"], value: 20, scale_sketch: true }, meta(scaled, "20 wide, scales")));
    must(scaled.amend(w.feature, { type: "Auto", value: 30 }, meta(scaled, "30 wide")));
    const corner = scaled.sketches().at(-1)!.points.find((p) => p.id === "p3")!.pos;
    expect(corner[0]).toBeCloseTo(30, 9);
    expect(corner[1]).toBeCloseTo(20, 9);
  });

  // The preview still holds the definition whole, the amend that lands only its expression.
  it("previews an amend that types a definition into a dimension turned over", () => {
    for (const value of [-20, 20]) {
      const ops = open();
      for (const point of [[0, 0], [20, 0]] as [number, number][]) must(ops.sketch.point({ point }, meta(ops, "a point")));
      const [a, b] = view(ops).points.slice(-2).map((p) => p.id) as [string, string];
      const d = must(ops.sketch.dimension({ entities: [a, b], value }, meta(ops, "their distance"))).feature!;
      const amend = (m: ReturnType<typeof meta>) => ops.amend(d, { value: "w = 10" }, m);
      must(ops.preview(amend));
      must(amend(meta(ops, "a parameter for it")));
      expect(Math.hypot(at(ops, a)[0] - at(ops, b)[0], at(ops, a)[1] - at(ops, b)[1])).toBeCloseTo(10, 9);
    }
  });

  // An amend that turns the measured axis by `orientation` reads the value's sign afresh, as one by `type` does, and an
  // `orientation` sent back as it was changes nothing.
  it("amends a dimension's orientation as it amends its type", () => {
    const amended = (made: Record<string, unknown>, change: Record<string, unknown>) => {
      const ops = open();
      must(ops.sketch.point({ point: [0, 0] }, meta(ops, "a point")));
      must(ops.sketch.point({ point: [20, 12] }, meta(ops, "another")));
      const [a, b] = ops.sketches().at(-1)!.points.slice(-2).map((p) => p.id) as [string, string];
      const d = must(ops.sketch.dimension({ entities: [a, b], ...made, value: -20 } as never, meta(ops, "along x, turned over")));
      must(ops.amend(d.feature, change, meta(ops, "amended")));
      return ops.sketches().at(-1)!.points.at(-1)!.pos;
    };
    const up = amended({ type: "horizontal" }, { type: "vertical", value: 15 });
    expect(up[1]).toBeCloseTo(15, 9);
    expect(amended({ orientation: "horizontal" }, { orientation: "vertical", value: 15 })).toEqual(up);
    expect(amended({ orientation: "horizontal" }, { orientation: "Horizontal", value: 15 })).toEqual(amended({ orientation: "horizontal" }, { value: 15 }));
    // An auto dimension's text moved along the same axis measures the same, and keeps the side.
    const above = { text_at: [10, 30] };
    expect(amended(above, { text_at: [12, 32], value: 15 })).toEqual(amended(above, { value: 15 }));

    const toLine = (change: Record<string, unknown>) => {
      const ops = open();
      must(ops.sketch.line({ points: [[0, 0], [40, 0]], infer: false }, meta(ops, "a line")));
      must(ops.sketch.constraintFix({ entities: ["l1"] }, meta(ops, "held")));
      const p = must(ops.sketch.point({ point: [20, 12] }, meta(ops, "a point above it"))).created!.points[0]!;
      const d = must(ops.sketch.dimension({ entities: [p, "l1"], value: -20 }, meta(ops, "below it")));
      must(ops.amend(d.feature, change, meta(ops, "amended")));
      expect(last(ops).kind).toMatchObject({ kind: "point_line_distance", value: 15 });
      return ops.sketches().at(-1)!.points.find((q) => q.id === p)!.pos;
    };
    const below = toLine({ value: 15 });
    expect(below[1]).toBeCloseTo(-15, 9);
    for (const words of [{ orientation: "vertical" }, { type: "vertical" }, { type: "distance" }]) {
      const at = toLine({ ...words, value: 15 });
      expect(at[1], JSON.stringify(words)).toBeCloseTo(-15, 9);
      expect(toLine({ ...words, value: -15 })[1], JSON.stringify(words)).toBeCloseTo(15, 9);
    }
  });

  // A dimension keeps its side while it measures the same thing, whatever else an amend changes: only a negative value
  // sent turns it over, so moving the text, a value of zero, a formula and a parameter that changes size put the point
  // where value edits alone would. A parameter that would turn the size negative is refused (tests/parameters-refused.test.ts).
  describe("keeps its side through every order of amends and parameter changes", () => {
    type Edit = { readonly value?: number | string; readonly moved?: true; readonly w?: number };
    const values: Edit[] = [{ value: 0, moved: true }, { value: -9, moved: true }, { value: "=w", moved: true }];
    const edits: Edit[] = [...values, { value: "=w" }, { moved: true }, { w: 0 }, { w: 12 }, { w: -12 }];
    const kinds = [
      { kind: "distance_x", at: [20, 12], made: { text_at: [10, 30] }, texts: [[12, 32], [13, 33]], axis: 0 },
      { kind: "distance", at: [20, 0], made: { type: "distance" }, texts: [[12, 1], [13, 1]], axis: 0 },
      { kind: "distance", at: [20, 0], made: { type: "distance", if_redundant: "driven" }, texts: [[12, 1], [13, 1]], axis: 0 },
      { kind: "point_line_distance", at: [20, 12], made: {}, texts: [[12, 5], [13, 5]], axis: 1 }, // to the design's X axis
      { kind: "distance_y", at: [20, 12], made: { type: "vertical" }, texts: [[33, 7], [34, 7]], axis: 1 }, // from the middle of a line on it
    ] as const;
    for (const { kind, at, made, texts, axis } of kinds) it(`${kind} ${JSON.stringify(made)}`, () => {
      const wrong: string[] = [];
      for (const order of values.flatMap((a) => edits.flatMap((b) => edits.map((c) => [a, b, c])))) {
        const ops = open();
        must(ops.execute("parameters.add", { name: "w", expression: "0 mm" }, meta(ops, "a width")));
        const from = kind === "point_line_distance" ? { axis: "X" } : kind === "distance_y" ? middle(ops, [[0, 0], [40, 0]], true) : must(ops.sketch.point({ point: [0, 0] }, meta(ops, "a point, held on the origin"))).created!.points[0]!;
        const point = must(ops.sketch.point({ point: [...at] }, meta(ops, "another"))).created!.points[0]!;
        const d = must(ops.sketch.dimension({ entities: [from, point], ...made, value: -20 } as never, meta(ops, "turned over"))).feature!;
        expect(last(ops).kind.kind).toBe(kind);
        // What the point should do: the size follows the value, and the side turns only when a negative value is sent.
        let w = 0, side = -1, texted = 0, formula = false, size = (): number => 20;
        for (const [i, { value, moved, w: next }] of order.entries()) {
          if (next !== undefined) {
            const r = ops.execute("parameters.change", { name: "w", expression: `${next} mm` }, meta(ops, "the width"));
            if (formula && next < 0 && w >= 0) refused(r, "BadParams");
            else {
              must(r);
              w = next;
            }
          } else must(ops.amend(d, { ...(value === undefined ? {} : { value }), ...(moved ? { text_at: texts[texted++ % 2] } : {}) }, meta(ops, "amended")));
          if (value !== undefined) {
            formula = typeof value === "string";
            size = typeof value === "number" ? () => Math.abs(value) : () => Math.abs(w);
            if ((typeof value === "number" ? value : w) < 0) side = -side;
          }
          const is = ops.sketches().at(-1)!.points.find((p) => p.id === point)!.pos[axis];
          if (Math.abs(is - side * size()) > 1e-6) wrong.push(`${kind} ${JSON.stringify(order.slice(0, i + 1))}: at ${is}, not ${side * size()}`);
        }
        if (canonical(reopened(ops).sketches().at(-1)!.points) !== canonical(view(ops).points)) wrong.push(`${kind} ${JSON.stringify(order)}: opens otherwise`);
      }
      expect(wrong).toEqual([]);
    });

    // Whose side the value's sign gives.
    it("along y it is another distance", () => {
      const ops = open();
      must(ops.sketch.point({ point: [0, 0] }, meta(ops, "a point")));
      must(ops.sketch.point({ point: [20, 12] }, meta(ops, "another")));
      const d = must(ops.sketch.dimension({ entities: ops.sketches().at(-1)!.points.slice(-2).map((p) => p.id), text_at: [10, 30], value: -20 } as never, meta(ops, "along x, turned over"))).feature!;
      must(ops.amend(d, { value: 0, type: "vertical" }, meta(ops, "along y")));
      must(ops.amend(d, { value: 15 }, meta(ops, "apart again")));
      expect(ops.sketches().at(-1)!.points.at(-1)!.pos[1]).toBeCloseTo(15, 9);
    });
  });

  // What the kept side does not reach: a reference turns nothing and starts from the drawing, `value: null` measures
  // the drawing, and where the sketch allows one side only the kept one is solved for, whatever sign the value has.
  it("keeps no side for a reference or a measured value, and solves for the kept side alone", () => {
    const pair = (made: Record<string, unknown>, within = false) => {
      const ops = open();
      must(ops.execute("parameters.add", { name: "w", expression: "10 mm" }, meta(ops, "a width")));
      const [a, b] = [[0, 0], [20, within ? 19 : 12]].map((point) => must(ops.sketch.point({ point: point as [number, number] }, meta(ops, "a point"))).created!.points[0]!) as [string, string];
      // The first point needs no fix: drawn on the origin, it is held there.
      if (within) {
        // 20 from a point 5 to the right of the first: it can go from 15 left of the first to 25 right of it.
        const c = must(ops.sketch.point({ point: [5, 0] }, meta(ops, "a third"))).created!.points[0]!;
        must(ops.sketch.constraintFix({ entities: [c] }, meta(ops, "held")));
        must(ops.sketch.dimension({ entities: [c, b], type: "distance", value: 20 }, meta(ops, "20 from it")));
      }
      const d = must(ops.sketch.dimension({ entities: [a, b], text_at: [10, 30], ...made } as never, meta(ops, "along x"))).feature!;
      const amend = (change: Record<string, unknown>) => ops.amend(d, change, meta(ops, "amended"));
      const width = (mm: number) => must(ops.execute("parameters.change", { name: "w", expression: `${mm} mm` }, meta(ops, "the width")));
      return { amend, width, ends: [a, b], params: () => ops.foldedSteps().at(-1)!.params, x: () => ops.sketches().at(-1)!.points.find((p) => p.id === b)!.pos[0], kind: () => last(ops) };
    };
    const turned = pair({ value: -20 });
    must(turned.amend({ driven: true }));
    expect(turned.x()).toBeCloseTo(20, 9);
    const reference = pair({ value: -20, driven: true });
    must(reference.amend({ driven: false }));
    expect(reference.x()).toBeCloseTo(-20, 9);
    // The value is recorded with the sign of its side, as a value edit records it, so another axis finds one or the other.
    const recorded = [{}, { text_at: [12, 32] }].map((text) => {
      const p = pair({ value: -20 });
      must(p.amend({ value: 15, ...text }));
      return p.params();
    });
    expect(recorded.map((p) => p["value"])).toEqual([-15, -15]);
    // The corner two lines share is one point, whichever line it is named by.
    const lines = open();
    must(lines.sketch.line({ points: [[0, 0], [20, 12], [30, 0]], infer: false }, meta(lines, "two lines")));
    const run = must(lines.sketch.dimension({ entities: ["l1.start", "l2.start"], type: "horizontal", value: -20 }, meta(lines, "a run, turned over"))).feature!;
    must(lines.amend(run, { value: 15, entities: ["l1.start", "l1.end"] }, meta(lines, "shorter")));
    expect(end(lines, "l1", "end")[0]).toBeCloseTo(-15, 9);
    // The two points named in the other order are as far apart.
    const swapped = pair({ value: -20 });
    must(swapped.amend({ value: 15, entities: [...swapped.ends].reverse() }));
    expect(swapped.x()).toBeCloseTo(-15, 9);
    const measured = pair({ value: -30 });
    must(measured.amend({ value: null, text_at: [12, 32] }));
    expect(measured.kind().kind).toMatchObject({ kind: "distance_x", value: 20 });
    expect(measured.x()).toBeCloseTo(20, 9);

    const near = pair({ value: -10 }, true);
    expect(near.x()).toBeCloseTo(-10, 6);
    refused(near.amend({ value: 20, text_at: [12, 32] }), "BadParams");
    expect(near.x()).toBeCloseTo(-10, 6);
    must(near.amend({ value: -20, text_at: [12, 32] }));
    expect(near.x()).toBeCloseTo(20, 6);
    // The parameter changes size and the point stays on its side: so does it when only the text moves.
    const driven = pair({ value: "w" }, true);
    driven.width(20);
    expect(driven.x()).toBeCloseTo(20, 6);
    must(driven.amend({ text_at: [12, 32] }));
    expect(driven.x()).toBeCloseTo(20, 6);
  });

  // A dimension keeps its side when an amend names what it measures otherwise: each pair of names below gives one
  // constraint, or one between points in the same place, and in either order.
  it("keeps its side when the same measurement is named otherwise", () => {
    type Names = readonly unknown[];
    const drawn = () => {
      const ops = open();
      must(ops.sketch.line({ points: [[5, 5], [25, 17], [60, 22]], infer: false }, meta(ops, "two lines")));
      must(ops.sketch.line({ points: [[5, 60], [45, 60]], infer: false }, meta(ops, "a level line")));
      must(ops.sketch.line({ points: [[9, 80], [49, 80]], infer: false }, meta(ops, "one above it")));
      // l5 starts on the origin, tied to it; q is the middle of l3 already; a line lies on the design's X axis.
      must(ops.sketch.line({ points: [[0, 0], [-30, 40]] }, meta(ops, "a line from the origin")));
      expect(view(ops).constraints.some((c) => c.kind.kind === "coincident")).toBe(true);
      const q = must(ops.sketch.point({ point: [25, 60] }, meta(ops, "a point"))).created!.points[0]!;
      must(ops.sketch.constraintMidpoint({ point: q, line: "l3" }, meta(ops, "in the middle")));
      const world = must(ops.sketch.project({ refs: [{ axis: "X" }] }, meta(ops, "the design's X axis"))).created!.curves[0]!;
      const x = must(ops.sketch.dimension({ entities: ["x", "l4.end"] }, meta(ops, "draws the x axis"))).created!.curves[0]!;
      const p = must(ops.sketch.point({ point: [80, 0] }, meta(ops, "a point level with the origin"))).created!.points[0]!;
      return { ops, q, x, world, p };
    };
    const { q, x, world, p } = drawn();
    const same: [Names, Names, string][] = [
      [["l1"], ["l1.start", "l1.end"], "horizontal"],
      [["l1"], ["l1.end", "l1.start"], "vertical"],
      [["l1.start", "l1.end"], ["l2.start", "l1.start"], "distance"],
      [["origin", "l1.end"], ["l5.start", "l1.end"], "horizontal"],
      [["l3", "l4"], ["l3.start", "l4"], "auto"],
      [["l4.start", "l3"], ["l3", "l4.start"], "auto"],
      [["mid:l3", "l1.end"], [q, "l1.end"], "horizontal"],
      [["mid:l4", "l1.end"], ["mid:l4", "l2.start"], "horizontal"],
      [["x", "l1.end"], [x, "l2.start"], "auto"],
      [[{ axis: "X" }, "l1.end"], [world, "l2.start"], "auto"],
      // Drawn level, so only their order says which is on which side.
      [["origin", p], ["l5.start", p], "vertical"],
      [["l3"], ["l3.start", "l3.end"], "vertical"],
    ];
    const wrong: string[] = [];
    for (const [first, second, type] of same) for (const [from, to] of [[first, second], [second, first], [first, [...second].reverse()]] as const) {
      const amended = (change: Record<string, unknown>) => {
        const { ops } = drawn();
        const d = must(ops.sketch.dimension({ entities: from, type, value: -10 } as never, meta(ops, "turned over"))).feature!;
        must(ops.amend(d, { value: 12, ...change }, meta(ops, "a little more")));
        if (canonical(view(reopened(ops)).points) !== canonical(view(ops).points)) wrong.push(`${JSON.stringify([from, to])} opens otherwise`);
        return ["l1", "l2", "l3", "l4", "l5"].flatMap((l) => ["start", "end"].flatMap((e) => end(ops, l, e as "start"))).concat(at(ops, p)).map((v) => Math.round(v * 1e5) / 1e5);
      };
      if (canonical(amended({ entities: to })) !== canonical(amended({}))) wrong.push(`${type} ${JSON.stringify(from)} as ${JSON.stringify(to)}`);
    }
    expect(wrong).toEqual([]);
    // Another end is another measurement, on the side that end stands on, also of one line on an axis.
    for (const [from, to] of [["l1.end", "l2.end"], [`${x}.start`, `${x}.end`]] as const) {
      const { ops } = drawn();
      const base = from === "l1.end" ? "l1.start" : "l2.end";
      const across = (name: string) => at(ops, resolved(ops, name))[0] - at(ops, resolved(ops, base))[0];
      const drawnAt = Math.sign(across(to));
      const d = must(ops.sketch.dimension({ entities: [base, from], type: "horizontal", value: -10 }, meta(ops, "turned over"))).feature!;
      must(ops.amend(d, { value: 12, entities: [base, to] }, meta(ops, "to another end")));
      expect(across(to), to).toBeCloseTo(12 * drawnAt, 6);
    }
  });

  // A rebind that answers a gone edge with another one leaves the dimension on its side, and so does every amend after
  // it, whether it leaves the entities alone or names the edge the rebind chose.
  it("keeps its side of the edge a rebind answered it with", () => {
    for (const [y, older] of [[25, false], [5, false], [25, true]] as const) {
      const back = (ops: PilotCadOps, step: string) => ({ edge: { step, role: "side:l3|top" } });
      const amended = (change: (q: string, now: unknown) => Record<string, unknown>) => {
        let ops = new PilotCadOps(kernel, solver);
        const plate = box(ops).extrude.feature, small = box(ops, { p1: [10, 10], distance: 5, name: "Small" }).extrude.feature;
        const third = box(ops, { p1: [10, 12], distance: 5, name: "Third" }).extrude.feature;
        must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
        const q = must(ops.sketch.point({ point: [20, y], connect: false }, meta(ops, "a point"))).created!.points[0]!;
        const d = must(ops.sketch.dimension({ entities: [q, back(ops, plate)], value: -5 } as never, meta(ops, "turned over"))).feature!;
        must(ops.sketch.finish({}, meta(ops, "done")));
        if (older) ops = savedBefore(ops, "flipAnew");
        must(ops.retract(plate, meta(ops, "no plate")));
        must(ops.resolve(ops.getState().conflicts[0]!.conflictKey, { rebind: back(ops, small).edge }, meta(ops, "the small box's edge")));
        // Turned over from where it was drawn: 25 lies above the small box's edge at 10, 5 below it.
        expect(at(ops, q)[1]).toBeCloseTo(y === 25 ? 5 : 15, 6);
        must(ops.amend(d, { value: 4, ...change(q, back(ops, small)) } as never, meta(ops, "a little less")));
        expect(at(reopened(ops), q)).toEqual(at(ops, q));
        const y4 = at(ops, q)[1];
        // Decided with the small box's edge now, which the entities may still name as the plate's.
        must(ops.amend(d, { value: 3, text_at: [2, 2] }, meta(ops, "less again")));
        expect(at(ops, q)[1] - 10).toBeCloseTo((y4 - 10) * 0.75, 6);
        // Gone as well, and answered once more: the step's record names the small box's edge, its entities maybe the plate's.
        must(ops.retract(small, meta(ops, "no small box")));
        must(ops.resolve(ops.getState().conflicts[0]!.conflictKey, { rebind: back(ops, third).edge }, meta(ops, "the third box's edge")));
        const y3 = at(ops, q)[1];
        expect(Math.abs(y3 - 12)).toBeCloseTo(3, 6);
        must(ops.amend(d, { value: 3, entities: [q, back(ops, third)] } as never, meta(ops, "as it is, by the edge it has now")));
        expect(at(ops, q)[1]).toBeCloseTo(y3, 6);
        return y4;
      };
      for (const change of [() => ({}), () => ({ driven: false }), (q: string, now: unknown) => ({ entities: [q, now] }), (q: string, now: unknown) => ({ entities: [now, q] })]) {
        expect(amended(change), `${y} ${older} ${String(change)}`).toBeCloseTo(y === 25 ? 6 : 14, 6);
      }
    }
  });

  // A dimension keeps its side when two lines drawn joined are parted after it: the name it was given stands for
  // another point then, and the amend that leaves it, turns the two round or names a line by its ends means the same
  // dimension still.
  it("keeps its side when the lines it names are parted", () => {
    const parted = (entities: readonly unknown[], change: Record<string, unknown>) => {
      const ops = open();
      must(ops.sketch.line({ points: [[5, 5], [25, 17]], infer: false }, meta(ops, "a line")));
      const second = must(ops.sketch.line({ points: [[25, 17], [70, 40]], infer: false }, meta(ops, "one from its end"))).feature!;
      must(ops.sketch.point({ point: [90, 80] }, meta(ops, "a point")));
      const d = must(ops.sketch.dimension({ entities, type: "horizontal", value: -10 } as never, meta(ops, "turned over"))).feature!;
      must(ops.amend(second, { points: [[30, 25], [70, 40]] }, meta(ops, "parted")));
      must(ops.amend(d, { value: 12, ...change }, meta(ops, "a little more")));
      const x = (ref: string) => at(ops, resolved(ops, ref))[0];
      expect(view(reopened(ops)).points).toEqual(view(ops).points);
      return entities.length === 1 ? x("l2.end") - x("l2.start") : x("p1") - x("l2.start");
    };
    // The two turned round, a text, or what to do when it is redundant, and nothing else: a value edit, which keeps the points
    // the step recorded.
    for (const change of [{ entities: ["p1", "l2.start"] }, { text_at: [31, 91] }, { if_redundant: "driven" }]) {
      expect(parted(["l2.start", "p1"], change), JSON.stringify(change)).toBeCloseTo(parted(["l2.start", "p1"], {}), 6);
    }
    for (const change of [{ entities: ["l2.start", "l2.end"] }, { entities: ["l2.end", "l2.start"] }]) {
      expect(parted(["l2"], change), JSON.stringify(change)).toBeCloseTo(-12, 6);
    }
    expect(parted(["l2"], { text_at: [31, 91] })).toBeCloseTo(parted(["l2"], {}), 6);
    // In a design saved before, whose record says where the middle stands: it is measured from the end `l2.start` names
    // now, on the side it was on.
    const ops = open();
    must(ops.sketch.line({ points: [[5, 5], [25, 17]], infer: false }, meta(ops, "a line")));
    const second = must(ops.sketch.line({ points: [[25, 17], [70, 40]], infer: false }, meta(ops, "one from its end"))).feature!;
    must(ops.sketch.line({ points: [[30, 60], [55, 72]], infer: false }, meta(ops, "a third")));
    const d = must(ops.sketch.dimension({ entities: ["l2.start", "mid:l3"], type: "horizontal", value: -10 }, meta(ops, "turned over"))).feature!;
    const old = savedBefore(ops, "flipAnew");
    const middle = () => (end(old, "l3", "start")[0] + end(old, "l3", "end")[0]) / 2;
    must(old.amend(second, { points: [[30, 25], [70, 40]] }, meta(old, "parted")));
    expect(middle() - end(old, "l1", "end")[0]).toBeCloseTo(10, 6);
    const stood = view(old).points;
    for (const change of [{ text_at: [31, 91] }, { if_redundant: "driven" }]) {
      must(old.amend(d, change as never, meta(old, "nothing it measures")));
      expect(view(old).points).toEqual(stood);
    }
    must(old.amend(d, { type: "vertical" }, meta(old, "decided anew")));
    must(old.amend(d, { type: "horizontal" }, meta(old, "and back")));
    expect(middle() - end(old, "l2", "start")[0]).toBeCloseTo(10, 6);
  });

  // A line's middle a dimension made goes on from where its line is: a line moved to the other side of the reference is
  // measured and flipped from there, so moving only the text moves nothing.
  it("turns a line's middle over from where its line is now", () => {
    for (const values of [[-10], [10, -10], [10, -10, 10]]) {
      const ops = open();
      const line = must(ops.sketch.line({ points: [[5, 5], [25, 17]], infer: false }, meta(ops, "a line"))).feature!;
      const d = must(ops.sketch.dimension({ entities: ["l1.start", "mid:l1"], type: "horizontal", value: values[0]! }, meta(ops, "half its run"))).feature!;
      for (const value of values.slice(1)) must(ops.amend(d, { value }, meta(ops, "turned over")));
      const run = () => end(ops, "l1", "end")[0] - end(ops, "l1", "start")[0];
      expect(run()).toBeCloseTo(-20, 6);
      must(ops.amend(line, { points: [[5, 5], [-20, 17]] }, meta(ops, "the other way")));
      expect(run()).toBeCloseTo(20, 6);
      const was = view(ops).points;
      must(ops.amend(d, { text_at: [1, 2] }, meta(ops, "only its text")));
      for (const q of was) at(ops, q.id).forEach((v, i) => expect(v).toBeCloseTo(q.pos[i]!, 6));
      expect(view(reopened(ops)).points).toEqual(view(ops).points);
    }
    // The first dimension scales the drawing: the middle is flipped from the scaled line's to the last digit, also when it
    // opens again, or the solver goes elsewhere from it.
    const scaled = open();
    must(scaled.sketch.line({ points: [[1, -33.8], [22.9, -23.2]], infer: false }, meta(scaled, "a line")));
    must(scaled.sketch.line({ points: [[22.9, -23.2], [1.4, -29.4]], infer: false }, meta(scaled, "one from its end")));
    must(scaled.sketch.dimension({ entities: ["l2.end", "mid:l2"], scale_sketch: true, value: -20 }, meta(scaled, "half of it")));
    expect(view(reopened(scaled)).points).toEqual(view(scaled).points);
  });

  // Every negative value turns a line's middle over from where it stands, also the second and third in a row, in a
  // design saved before too.
  it("turns a line's middle over with every negative value", () => {
    for (const entities of [["origin", "mid:l1"], ["mid:l1", "origin"], ["mid:l1", "l1.end"]]) {
      const ops = open();
      must(ops.sketch.line({ points: [[5, 5], [25, 17]], infer: false }, meta(ops, "a line")));
      const d = must(ops.sketch.dimension({ entities, type: "horizontal", value: -7 }, meta(ops, "turned over"))).feature!;
      const old = savedBefore(ops, "flipAnew");
      const reach = (x: PilotCadOps) => (entities.includes("origin") ? (end(x, "l1", "start")[0] + end(x, "l1", "end")[0]) / 2 : end(x, "l1", "end")[0] - end(x, "l1", "start")[0]);
      expect(reach(ops), String(entities)).toBeLessThan(0);
      for (const design of [ops, old]) {
        for (const [value, more] of [[-9], [-11], [8], [-6], [-9, { text_at: [1, 2] }], [7, { text_at: [3, 4] }], [-5, { entities: [...entities].reverse() }], [-10]] as const) {
          const was = Math.sign(reach(design));
          must(design.amend(d, { value, ...more } as never, meta(design, String(value))));
          expect(Math.sign(reach(design)), `${entities} ${value}`).toBe(was * Math.sign(value));
          expect(view(reopened(design)).points).toEqual(view(design).points);
        }
        const stood = view(design).points;
        must(design.amend(d, { text_at: [5, 6] }, meta(design, "only its text")));
        for (const q of stood) at(design, q.id).forEach((v, i) => expect(v).toBeCloseTo(q.pos[i]!, 6));
      }
    }
  });

  // The middle a dimension placed on a line keeps its id when an amend names its two lines in the other order, so a
  // later step that names that point holds the same line.
  it("keeps each line's middle when the two are named in the other order", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [20, 4]], infer: false }, meta(ops, "a line")));
    must(ops.sketch.line({ points: [[0, 30], [30, 42]], infer: false }, meta(ops, "another")));
    const d = must(ops.sketch.dimension({ entities: ["mid:l1", "mid:l2"], type: "vertical", value: 25 }, meta(ops, "between their middles"))).feature!;
    const onLines = () => view(ops).constraints.flatMap(({ kind }) => (kind.kind === "midpoint" ? [`${kind.point} on ${kind.curve}`] : [])).sort();
    must(ops.sketch.dimension({ entities: ["origin", "p1"], type: "horizontal", value: 14 }, meta(ops, "on the first one's middle")));
    const was = onLines();
    expect(was).toEqual(["p1 on l1", "p2 on l2"]);
    must(ops.amend(d, { entities: ["mid:l2", "mid:l1"], value: 26 }, meta(ops, "the other way round")));
    expect(onLines()).toEqual(was);
    // One of them replaced by a third line's: the other keeps its own.
    must(ops.sketch.dimension({ entities: ["origin", "p2"], type: "horizontal", value: 18 }, meta(ops, "on the second one's")));
    must(ops.amend(d, { entities: ["mid:l2", "l1.end"], value: 26 }, meta(ops, "to an end")));
    expect(onLines()).toEqual(["p2 on l2"]);
    // A third line's middle takes the place of the one it replaces, whichever is named first.
    must(ops.sketch.line({ points: [[50, 0], [80, 9]], infer: false }, meta(ops, "a third line")));
    const other = must(ops.sketch.line({ points: [[50, 40], [80, 52]], infer: false }, meta(ops, "a fourth"))).created!.curves[0]!;
    const e = must(ops.sketch.dimension({ entities: ["mid:l3", `mid:${other}`], type: "vertical", value: 40 }, meta(ops, "between those"))).feature!;
    const [third, fourth] = ["l3", other].map((l) => onLines().find((x) => x.endsWith(` on ${l}`))!.split(" ")[0]);
    must(ops.amend(e, { entities: ["mid:l3", "mid:l1"], value: 9 }, meta(ops, "the first line instead")));
    expect(onLines()).toEqual(expect.arrayContaining([`${third} on l3`, `${fourth} on l1`]));
  });

  // A side is kept only against the thing it was measured from: another axis is a new measurement, on the side of it
  // the point stands on, though its projection takes the id the first one had.
  it("reads the side afresh when a dimension is amended to another axis", () => {
    for (const [x, y] of [[{ axis: "X" }, { axis: "Y" }], ["x", "y"]] as const) {
      const amended = (change: Record<string, unknown>) => {
        const ops = open();
        const p = must(ops.sketch.point({ point: [20, 12] }, meta(ops, "a point"))).created!.points[0]!;
        const d = must(ops.sketch.dimension({ entities: [x, p], value: -10 } as never, meta(ops, "from the axis, turned over"))).feature!;
        expect(at(ops, p)[1]).toBeCloseTo(-10, 9);
        must(ops.amend(d, change["entities"] === "same" ? { ...change, entities: [p, x] } : change["entities"] === "other" ? { ...change, entities: [y, p] } : change, meta(ops, "amended")));
        expect(view(reopened(ops)).points).toEqual(view(ops).points);
        return at(ops, p);
      };
      expect(amended({ entities: "other", value: 15 })).toEqual([expect.closeTo(15, 9), expect.closeTo(12, 9)]);
      expect(amended({ entities: "same", value: 15 })).toEqual([expect.closeTo(20, 9), expect.closeTo(-15, 9)]);
      expect(amended({ text_at: [9, 3] })).toEqual([expect.closeTo(20, 9), expect.closeTo(-10, 9)]);
    }

    // The line of the sketch's x axis came from another dimension, which is gone: the axis is the same one.
    const ops = open();
    const [p, q] = [[20, 12], [50, 7]].map((point) => must(ops.sketch.point({ point: point as [number, number] }, meta(ops, "a point"))).created!.points[0]!) as [string, string];
    const first = must(ops.sketch.dimension({ entities: ["x", q], value: 7 }, meta(ops, "draws the axis line"))).feature!;
    const d = must(ops.sketch.dimension({ entities: ["x", p], value: -10 }, meta(ops, "uses it, turned over"))).feature!;
    must(ops.retract(first, meta(ops, "without the first")));
    must(ops.amend(d, { value: 14, text_at: [9, 3] }, meta(ops, "amended")));
    expect(at(ops, p)[1]).toBeCloseTo(-14, 9);
  });

  // The middle of a free line turned over to the other side of its reference opens there again, and stays there when it
  // is amended.
  it("opens the middle of a line on the side it was turned over to", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [40, 0]], infer: false }, meta(ops, "a line")));
    must(ops.sketch.constraintFix({ entities: ["l1"] }, meta(ops, "held")));
    const mid = middle(ops, [[10, 30], [30, 30]], false);
    const d = must(ops.sketch.dimension({ entities: [mid, "l1"], value: -20 }, meta(ops, "turned over"))).feature!;
    const height = (x: PilotCadOps) => (end(x, "l2", "start")[1] + end(x, "l2", "end")[1]) / 2;
    expect(height(ops)).toBeCloseTo(-20, 9);
    expect(view(reopened(ops)).points).toEqual(view(ops).points);
    // The amend keeps the ids too, though later steps have taken the next ones.
    must(ops.sketch.line({ points: [[60, 0], [70, 9]], infer: false }, meta(ops, "a later line")));
    must(ops.sketch.dimension({ entities: ["mid:l3", "l1"], value: 6 }, meta(ops, "a later dimension")));
    const ids = () => [...view(ops).points, ...view(ops).constraints].map((x) => x.id);
    const made = ids();
    must(ops.amend(d, { value: 15, text_at: [22, 5] }, meta(ops, "nearer")));
    expect(height(ops)).toBeCloseTo(-15, 9);
    expect(ids()).toEqual(made);
    expect(view(reopened(ops)).points).toEqual(view(ops).points);
    // One saved before 2026-12-24 opened on the side it was drawn on, and stays there as its value changes.
    const old = savedBefore(ops, "flipAnew");
    expect(height(old)).toBeCloseTo(15, 9);
    must(old.amend(d, { value: 18 }, meta(old, "a little more")));
    expect(height(old)).toBeCloseTo(18, 9);
    expect(height(reopened(old))).toBeCloseTo(18, 9);
    // So it does when another key changes with the value or alone, as with the value alone.
    for (const [change, value] of [[{ text_at: [30, 40] }, 18], [{ value: 12, text_at: [31, 41] }, 12], [{ value: 14, entities: ["l1", mid] }, 14]] as const) {
      const alone = reopened(old);
      must(alone.amend(d, { value }, meta(alone, "its value")));
      must(old.amend(d, change as never, meta(old, "amended")));
      expect(height(old), JSON.stringify(change)).toBeCloseTo(value, 9);
      expect(view(old).points).toEqual(view(alone).points);
      expect(view(reopened(old)).points).toEqual(view(old).points);
    }
    // As a reference it holds nothing: the line lies as it was drawn.
    must(old.amend(d, { driven: true }, meta(old, "a reference")));
    expect(height(old)).toBeCloseTo(30, 9);
  });

  // In a design saved before, an amend decides anew what it changes: a drawing that is to scale scales, another line's
  // middle or another direction is measured, a value taken away leaves the line as it was drawn, and a point drawn in
  // that middle takes the made one's place; an amend that changes none of it moves nothing but by its value.
  it("decides an older dimension anew when more than its value or text changes", () => {
    const amended = (change: Record<string, unknown>, dimension: Record<string, unknown> = { value: -7.5 }, before?: (ops: PilotCadOps, line: string, held: string) => void, older = true) => {
      const ops = open();
      const line = must(ops.sketch.line({ points: [[5, 5], [25, 17]], infer: false }, meta(ops, "a line"))).feature!;
      must(ops.sketch.line({ points: [[25, 17], [5, 45]], infer: false }, meta(ops, "one from its end")));
      must(ops.sketch.point({ point: [15, 31] }, meta(ops, "a point")));
      const held = must(ops.sketch.constraintMidpoint({ point: "p1", line: "l2" }, meta(ops, "in the second one's middle"))).feature!;
      const d = must(ops.sketch.dimension({ entities: ["origin", "mid:l1"], type: "horizontal", ...dimension } as never, meta(ops, "to its middle"))).feature!;
      const old = older ? savedBefore(ops, "flipAnew") : ops;
      before?.(old, line, held);
      must(old.amend(d, change, meta(old, "amended")));
      expect(view(reopened(old)).points).toEqual(view(old).points);
      const middle = (l: string) => (end(old, l, "start")[0] + end(old, l, "end")[0]) / 2;
      const [low, high] = [end(old, "l1", "start")[1], end(old, "l1", "end")[1]];
      return { l1: middle("l1"), l2: middle("l2"), height: (low + high) / 2, rise: high - low, on: view(old).constraints.flatMap(({ kind }) => (kind.kind === "midpoint" ? [kind.curve] : [])) };
    };
    // The drawing scales by twice; one that had scaled stays at that scale, as with the value alone.
    expect(amended({ scale_sketch: true, value: 30 })).toMatchObject({ l1: expect.closeTo(30, 6), rise: expect.closeTo(24, 6) });
    for (const value of [30, -30]) for (const older of [true, false]) {
      const scaled = { value, scale_sketch: true };
      expect(amended({ value: 60, text_at: [1, 2] }, scaled, undefined, older)).toEqual(amended({ value: 60 }, scaled, undefined, older));
      // So does one whose value was edited since, to the other side of the origin.
      const edited = (ops: PilotCadOps) => must(ops.amend(ops.foldedSteps().at(-1)!.stepId, { value: -40 }, meta(ops, "turned over")));
      const turned = amended({ value: 40 }, scaled, edited, older);
      expect(Math.abs(turned.l1)).toBeCloseTo(40, 6);
      for (const [change, side] of [[{ text_at: [1, 2] }, 1], [{ value: 40, text_at: [1, 2] }, 1], [{ value: -40, text_at: [1, 2] }, -1]] as const) {
        expect(amended(change, scaled, edited, older).l1, JSON.stringify([value, older, change])).toBeCloseTo(side * turned.l1, 6);
      }
    }
    expect(amended({ entities: ["origin", "mid:l2"], value: -15 })).toMatchObject({ l2: expect.closeTo(-15, 6), on: ["l2"] });
    // Along y it lands where a new dimension puts it.
    const { l1, height } = amended({ text_at: [1, 2] }, { type: "vertical", value: -11 }, undefined, false);
    expect(amended({ type: "vertical", value: -11 })).toMatchObject({ l1: expect.closeTo(l1, 6), height: expect.closeTo(height, 6) });
    expect(height).toBeCloseTo(-11, 6);
    // Without a value nothing moves the line from where it was drawn, or an earlier step has put it since.
    for (const more of [{}, { text_at: [1, 2] }]) expect(amended({ value: null, ...more })).toMatchObject({ l1: expect.closeTo(15, 9), rise: 12 });
    expect(amended({ text_at: [1, 2] }, {}, (ops, line) => must(ops.amend(line, { points: [[-95, 5], [25, 17]] }, meta(ops, "much longer"))))).toMatchObject({ l1: expect.closeTo(-35, 9), rise: 12 });
    // A point the user holds there since: it is measured on the side the line stands on, which is the right one in the
    // design saved before and the left one in one saved since. Naming it leaves the step's own middle out, a text does not.
    for (const [more, on] of [[{ entities: ["origin", "p1"] }, ["l1"]], [{ text_at: [1, 2] }, ["l1", "l1"]]] as const) for (const older of [true, false]) {
      const held = (change: Record<string, unknown>) => amended({ ...change, ...more }, { value: -7.5 }, (ops, _line, step) => must(ops.amend(step, { line: "l1" }, meta(ops, "in the first one's middle"))), older);
      for (const value of [undefined, 9, -9]) {
        const x = (value ?? 7.5) * (older ? 1 : -1);
        expect(held(value === undefined ? {} : { value }), JSON.stringify([more, value, older])).toMatchObject({ l1: expect.closeTo(x, 6), on });
      }
    }
  });

  // A turned over dimension from a body's edge, in a design saved before, can name the line that edge was projected to
  // instead, and the edge again.
  it("measures an older dimension from an edge or from its projection", () => {
    const ops = new PilotCadOps(kernel, solver), plate = box(ops).extrude.feature!, edge = { edge: { step: plate, role: "side:l3|top" } };
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a second sketch")));
    const line = must(ops.sketch.project({ refs: [edge] } as never, meta(ops, "the edge"))).created!.curves[0]!;
    const p = must(ops.sketch.point({ point: [20, 45] }, meta(ops, "a point"))).created!.points[0]!;
    const d = must(ops.sketch.dimension({ entities: [p, edge], value: -5 } as never, meta(ops, "turned over"))).feature!;
    expect(at(ops, p)[1]).toBeCloseTo(25, 6);
    const old = savedBefore(ops, "flipAnew");
    for (const [change, y] of [[{ entities: [p, line] }, 25], [{ entities: [p, edge], value: 8 }, 22], [{ entities: [line, p], text_at: [1, 2] }, 22], [{ value: -4 }, 34]] as const) {
      must(old.amend(d, change as never, meta(old, "amended")));
      expect(at(old, p)[1], JSON.stringify(change)).toBeCloseTo(y, 6);
      expect(view(reopened(old)).points).toEqual(view(old).points);
    }
  });

  // An amend that measures from something else puts the point on the side of it where it stands now with a positive
  // value, and across with a negative one, whatever the step measured before: another line, another direction, the edge
  // itself where the step names a projection a rebind has moved to that edge, and also for a design saved before.
  it("measures from something else on the side the point stands on", () => {
    const wrong: string[] = [];
    const across = ["l1", "l2", "l1.start", "l1.end", "l2.start", "l2.end", "x", "y", "origin"];
    for (const older of [false, true]) for (const first of [-9, 9]) for (const from of across) for (const type of ["horizontal", "vertical"]) {
      const design = () => {
        const ops = open();
        must(ops.sketch.line({ points: [[-20, 3], [-6, 41]], infer: false }, meta(ops, "a line")));
        must(ops.sketch.line({ points: [[30, -12], [44, 25]], infer: false }, meta(ops, "another")));
        for (const line of ["l1", "l2"]) must(ops.sketch.constraintFix({ entities: [line] }, meta(ops, "held")));
        const p = must(ops.sketch.point({ point: [12, 14] }, meta(ops, "a point"))).created!.points[0]!;
        const d = must(ops.sketch.dimension({ entities: ["origin", p], type: "horizontal", value: first }, meta(ops, "from the origin"))).feature!;
        return { ops: older && first < 0 ? savedBefore(ops, "flipAnew") : ops, p, d };
      };
      const measured = (ops: PilotCadOps, p: string): number => {
        const [x, y] = at(ops, p), axis = from === "x" ? "y" : from === "y" ? "x" : null;
        if (axis !== null || from === "origin") return axis === "y" || (axis === null && type === "vertical") ? y : x;
        if (from.includes(".")) return type === "vertical" ? y - at(ops, resolved(ops, from))[1] : x - at(ops, resolved(ops, from))[0];
        const [a, b] = [end(ops, from, "start"), end(ops, from, "end")];
        return ((b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0])) / Math.hypot(b[0] - a[0], b[1] - a[1]);
      };
      for (const value of [4, -4]) {
        const { ops, p, d } = design();
        const was = Math.sign(measured(ops, p));
        must(ops.amend(d, { entities: [from, p], type, value } as never, meta(ops, "from something else")));
        const now = measured(ops, p);
        if (Math.abs(now - was * value) > 1e-6) wrong.push(`${from} ${type} ${value}, ${first} before${older ? ", saved before" : ""}: ${was} → ${now}`);
        if (canonical(view(reopened(ops)).points) !== canonical(view(ops).points)) wrong.push(`${from} ${type} ${value} opens otherwise`);
      }
    }
    expect(wrong).toEqual([]);

    // A line's middle stands where its line does now, not where it was drawn: at 15 then, at -7.5 now, with 5 in between.
    // So does the end of a line that was turned over along x and is measured straight.
    const free = (change: (p: string) => Record<string, unknown>) => {
      const ops = open();
      must(ops.sketch.line({ points: [[5, 20], [25, 40]], infer: false }, meta(ops, "a line")));
      const p = must(ops.sketch.point({ point: [5, -10] }, meta(ops, "a point"))).created!.points[0]!;
      must(ops.sketch.constraintFix({ entities: [p, "l1.start"].slice(0, change(p)["type"] === "distance" ? 2 : 1) }, meta(ops, "held")));
      const [entities, value] = change(p)["type"] === "distance" ? [["l1.start", "l1.end"], -20] : [["origin", "mid:l1"], -7.5];
      const d = must(ops.sketch.dimension({ entities, type: "horizontal", value } as never, meta(ops, "turned over"))).feature!;
      must(ops.amend(d, change(p), meta(ops, "amended")));
      expect(view(reopened(ops)).points).toEqual(view(ops).points);
      const [a, b] = [end(ops, "l1", "start"), end(ops, "l1", "end")];
      return { middle: (a[0] + b[0]) / 2, end: b };
    };
    expect(free((p) => ({ entities: [p, "mid:l1"], value: 4 })).middle).toBeCloseTo(1, 6);
    expect(free((p) => ({ entities: [p, "mid:l1"], value: -4 })).middle).toBeCloseTo(9, 6);
    expect(free(() => ({ entities: ["l1.start", "l1.end"], type: "distance", value: 28 })).end[1]).toBeGreaterThan(20);
    // A straight distance from another point, which it stands above, though more across than along the way it was drawn.
    const ops = open();
    const [p, below] = [[20, 0], [0, -25]].map((point) => must(ops.sketch.point({ point: point as [number, number] }, meta(ops, "a point"))).created!.points[0]!) as [string, string];
    must(ops.sketch.constraintFix({ entities: [below] }, meta(ops, "held")));
    const d = must(ops.sketch.dimension({ entities: ["origin", p], type: "distance", value: -20 }, meta(ops, "turned over"))).feature!;
    expect(at(ops, p)[0]).toBeCloseTo(-20, 6);
    must(ops.amend(d, { entities: [below, p], value: 30 }, meta(ops, "from below")));
    expect(at(ops, p)[1]).toBeGreaterThan(-25);

    // The step names a line an earlier Project made of an edge that is gone, and a rebind has moved to another box's.
    for (const now of ["line", "edge"]) for (const [value, y] of [[4, 6], [-4, 14]] as const) {
      const ops = new PilotCadOps(kernel, solver), top = (step: string) => ({ edge: { step, role: "side:l3|top" } });
      const plate = box(ops).extrude.feature!, small = box(ops, { p1: [10, 10], distance: 5, name: "Small" }).extrude.feature!;
      must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
      const line = must(ops.sketch.project({ refs: [top(plate)] } as never, meta(ops, "the plate's edge"))).created!.curves[0]!;
      const p = must(ops.sketch.point({ point: [20, 45], connect: false }, meta(ops, "a point"))).created!.points[0]!;
      const d = must(ops.sketch.dimension({ entities: [p, line], value: -5 }, meta(ops, "turned over"))).feature!;
      must(ops.sketch.finish({}, meta(ops, "done")));
      must(ops.retract(plate, meta(ops, "no plate")));
      must(ops.resolve(ops.getState().conflicts[0]!.conflictKey, { rebind: top(small).edge }, meta(ops, "the small box's edge")));
      expect(at(ops, p)[1]).toBeCloseTo(5, 6);
      must(ops.amend(d, { value, entities: [p, now === "line" ? line : top(small)], text_at: [1, 2] } as never, meta(ops, "amended")));
      expect(at(ops, p)[1], `${now} ${value}`).toBeCloseTo(y, 6);
      expect(view(reopened(ops)).points).toEqual(view(ops).points);
    }
  });

  // A straight distance that is turned over or at zero stays as the step has it when the amend names the same place
  // otherwise (the end of a line tied to the origin).
  it("keeps a straight distance that is turned over, or at zero, by its place", () => {
    const amended = (values: readonly number[], entities: readonly string[]) => {
      const ops = open();
      must(ops.sketch.line({ points: [[0, 0], [-20, 0]] }, meta(ops, "a line from the origin")));
      const line = must(ops.sketch.line({ points: [[5, 25], [25, 25]], infer: false, connect: false }, meta(ops, "another"))).created!.curves[0]!;
      const d = must(ops.sketch.dimension({ entities: ["origin", `${line}.end`], type: "distance", value: values[0]! }, meta(ops, "to its end"))).feature!;
      for (const value of values.slice(1)) must(ops.amend(d, { value }, meta(ops, String(value))));
      const [was, now] = ["origin", "l1.start"].map((from) => {
        const x = reopened(ops);
        must(x.amend(d, { value: 9, entities: entities.map((e) => (e === "from" ? from : `${line}.end`)) } as never, meta(x, from)));
        expect(view(reopened(x)).points).toEqual(view(x).points);
        return end(x, line, "end");
      }) as [readonly [number, number], readonly [number, number]];
      return Math.hypot(was[0] - now[0], was[1] - now[1]);
    };
    for (const values of [[7], [-7], [7, 0], [-7, 0]]) for (const entities of [["from", "end"], ["end", "from"]]) {
      expect(amended(values, entities), JSON.stringify([values, entities])).toBeLessThan(2);
    }
  });

  // An amend of a dimension whose point or line a later step has joined to another, cut or turned round goes through,
  // and a positive value keeps the side it stands on now.
  it("keeps the side it stands on after later steps", () => {
    type Later = (ops: PilotCadOps, points: readonly string[]) => void;
    const amended = (to: string, value: number, later: Later, change: (p: readonly string[]) => Record<string, unknown>) => {
      const ops = open(), points = [[-3, -40], [28, 33]].map((point) => must(ops.sketch.point({ point: point as [number, number], connect: false }, meta(ops, "a point"))).created!.points[0]!);
      must(ops.sketch.constraintFix({ entities: [points[0]!] }, meta(ops, "held")));
      for (const ends of [[[-60, 10], [-50, 20]], [[25, 30], [50, 41]]] as [number, number][][]) must(ops.sketch.line({ points: ends, infer: false, connect: false }, meta(ops, "a line")));
      const d = must(ops.sketch.dimension({ entities: ["origin", to === "p" ? points[1]! : to], type: "horizontal", value }, meta(ops, "a dimension"))).feature!;
      later(ops, points);
      const before = view(ops).points, ids = () => [view(ops).points, view(ops).constraints].map((xs) => xs.map((x) => x.id));
      const named = ids();
      must(ops.amend(d, change(points) as never, meta(ops, "amended")));
      expect(view(reopened(ops)).points).toEqual(view(ops).points);
      // A step after it names what it made by these.
      expect(ids()).toEqual(named);
      return { ops, before, points };
    };
    const join = (a: string, b: string): Later => (ops) => void must(ops.sketch.constraintCoincident({ a, b }, meta(ops, "joined")));
    // The start of l2 becomes the end of l1, and the lone point too.
    for (const [to, later] of [["l2.start", join("l1.end", "l2.start")], ["p", (ops, p) => join("l1.end", p[1]!)(ops, p)]] as [string, Later][]) {
      const text = amended(to, -25, later, () => ({ text_at: [1, 2] }));
      expect(view(text.ops).points).toEqual(text.before);
      const x = (change: Record<string, unknown>) => end(amended(to, -25, later, () => change).ops, "l1", "end")[0];
      expect(end(text.ops, "l1", "end")[0]).toBeCloseTo(-25, 6);
      expect(x({ value: 12, text_at: [1, 2] })).toBeCloseTo(-12, 6);
      expect(x({ value: -12, text_at: [1, 2] })).toBeCloseTo(12, 6);
      // From the held point, left of which it stands now and right of which it was drawn.
      const held = (value: number) => end(amended(to, -25, later, (p) => ({ entities: [p[0]!, to === "p" ? p[1]! : to], value })).ops, "l1", "end")[0];
      expect([held(12), held(-12)], to).toEqual([expect.closeTo(-15, 6), expect.closeTo(9, 6)]);
    }
    // A cut puts the end it measures on the new piece, under another name.
    const cut = amended("l2.end", 50, (ops) => {
      must(ops.sketch.line({ points: [[35, 20], [35, 50]], infer: false, connect: false }, meta(ops, "a line across")));
      must(ops.sketch.break({ curve: "l2", at: [45, 38.8] }, meta(ops, "cut")));
      expect(view(ops).points.some((q) => q.id === "l2.end")).toBe(false);
    }, () => ({ text_at: [1, 2] }));
    expect(view(cut.ops).points).toEqual(cut.before);

    // A later step turns the line round, so its end stands above the origin: drawn below it, and flipped twice to stay there.
    const turned = (value: number) => {
      const ops = open();
      must(ops.sketch.line({ points: [[20, 13.5], [-8.8, -17.2]], infer: false, connect: false }, meta(ops, "a line")));
      must(ops.sketch.line({ points: [[30, 14], [60, 24]], infer: false, connect: false }, meta(ops, "another")));
      const d = must(ops.sketch.dimension({ entities: ["l2"], type: "distance", value: 11.4 }, meta(ops, "a length"))).feature!;
      must(ops.sketch.dimension({ entities: ["l1"], type: "vertical", value: -33.8 }, meta(ops, "turned round")));
      expect(end(ops, "l1", "end")[1]).toBeGreaterThan(0);
      must(ops.amend(d, { entities: ["origin", "l1.end"], type: "vertical", value }, meta(ops, "from the origin")));
      expect(view(reopened(ops)).points).toEqual(view(ops).points);
      return end(ops, "l1", "end")[1];
    };
    expect([turned(15.7), turned(-15.7)]).toEqual([expect.closeTo(15.7, 6), expect.closeTo(-15.7, 6)]);
  });

  // A point stays on its side of a line that runs the other way now than it was drawn, a line on its own or a
  // rectangle's.
  it("keeps a point's side of a line that has been turned round", () => {
    for (const [value, y] of [[10, 30], [-10, 10]] as const) {
      const ops = open();
      must(ops.sketch.line({ points: [[5, 20], [45, 20]], infer: false, connect: false }, meta(ops, "a line")));
      must(ops.sketch.constraintHorizontalVertical({ line: "l1" }, meta(ops, "level")));
      must(ops.sketch.constraintFix({ entities: ["l1.start"] }, meta(ops, "held")));
      const p = must(ops.sketch.point({ point: [10, 35], connect: false }, meta(ops, "a point above"))).created!.points[0]!;
      const d = must(ops.sketch.dimension({ entities: ["l1"], type: "horizontal", value: -40 }, meta(ops, "turned round"))).feature!;
      expect(end(ops, "l1", "end")[0]).toBeCloseTo(-35, 6);
      must(ops.amend(d, { entities: ["l1", p], type: "auto", value }, meta(ops, "to the point")));
      expect(at(ops, p)[1], String(value)).toBeCloseTo(y, 6);
    }
    const ops = open();
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 20] }, meta(ops, "a rectangle")));
    must(ops.sketch.constraintFix({ entities: ["l1.start"] }, meta(ops, "held")));
    const p = must(ops.sketch.point({ point: [10, 35], connect: false }, meta(ops, "a point above"))).created!.points[0]!;
    must(ops.sketch.constraintFix({ entities: [p] }, meta(ops, "held")));
    const d = must(ops.sketch.dimension({ entities: ["l1"], type: "horizontal", value: -40 }, meta(ops, "turned round"))).feature!;
    must(ops.amend(d, { entities: ["l3", p], type: "auto", value: 10 }, meta(ops, "to the point")));
    expect(end(ops, "l3", "start")[1]).toBeCloseTo(25, 6);
  });

  // An amend whose value works on the side the dimension stands on only is taken, one to zero keeps the side for the
  // value after it, and the line an edge was projected to is not looked for where the last edge's was.
  it("finds the side it stands on where the drawn one says nothing", () => {
    // A narrow rectangle turned over in its height, which is then measured from its other end.
    const rect = open();
    must(rect.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [1, 50] }, meta(rect, "a rectangle")));
    must(rect.sketch.constraintHorizontalVertical({ line: "l3" }, meta(rect, "level, once more")));
    const height = must(rect.sketch.dimension({ entities: ["l1", "l2.end"], value: -28.7 }, meta(rect, "turned over"))).feature!;
    must(rect.amend(height, { entities: ["l3", "l1.start"], value: 21.2 }, meta(rect, "from the other end")));
    expect(end(rect, "l2", "end")[1] - end(rect, "l1", "start")[1]).toBeCloseTo(-21.2, 6);

    // Drawn right of both points, and left of them now. To zero and on from there, and along the other axis from zero.
    const measured = (first: number, ...changes: ((q: string, p: string, above: string) => Record<string, unknown>)[]) => {
      const ops = open(), [q, p, above] = [[-20, 0], [30, 0], [0, 10]].map((point) => must(ops.sketch.point({ point: point as [number, number] }, meta(ops, "a point"))).created!.points[0]!) as [string, string, string];
      must(ops.sketch.constraintFix({ entities: [q, above] }, meta(ops, "held")));
      const d = must(ops.sketch.dimension({ entities: ["origin", p], type: "horizontal", value: first }, meta(ops, "turned over"))).feature!;
      for (const change of changes) must(ops.amend(d, change(q, p, above) as never, meta(ops, "amended")));
      return at(ops, p);
    };
    const from = (value: number) => (q: string, p: string) => ({ entities: [q, p], value });
    expect(measured(-35, from(0))[0]).toBeCloseTo(-20, 6);
    expect(measured(-35, from(0), () => ({ value: 9 }))[0]).toBeCloseTo(-29, 6);
    expect(measured(-35, from(0), () => ({ value: -9 }))[0]).toBeCloseTo(-11, 6);
    // At zero from both, it is on the side the step has.
    for (const [value, x] of [[9, -9], [-9, 9]] as const) expect(measured(-35, () => ({ value: 0 }), (_q, p, above) => ({ entities: [above, p], value }))[0]).toBeCloseTo(x, 6);
    // Where it stands on neither side of what it measures from now, the sign counts as in a new dimension.
    expect(measured(-20, from(9))[0]).toBeCloseTo(-11, 6);
    expect(measured(-20, () => ({ value: 0 }), () => ({ type: "vertical", value: 9 }))[1]).toBeCloseTo(9, 6);

    // From the edge below it to the one above, whose projected line gets the first one's id.
    for (const [value, y] of [[5, 25], [-5, 35]] as const) {
      const ops = new PilotCadOps(kernel, solver), plate = box(ops).extrude.feature!, edge = (side: string) => ({ edge: { step: plate, role: `side:${side}|top` } });
      must(ops.sketch.create({ plane: "XY" }, meta(ops, "a second sketch")));
      const p = must(ops.sketch.point({ point: [20, 25] }, meta(ops, "a point"))).created!.points[0]!;
      const d = must(ops.sketch.dimension({ entities: [p, edge("l1")], value: 20 } as never, meta(ops, "above it"))).feature!;
      must(ops.amend(d, { entities: [p, edge("l3")], value } as never, meta(ops, "from the other edge")));
      expect(at(ops, p)[1], String(value)).toBeCloseTo(y, 6);
    }
  });

  // Two parallel lines named in the other order are measured from the other one's start, as a new dimension is, on the
  // side they stand on.
  it("measures two parallel lines from the one named first", () => {
    const ops = open();
    // Drawn level, so only the order says which is on which side.
    must(ops.sketch.line({ points: [[5, 60], [45, 60]], infer: false }, meta(ops, "a line")));
    must(ops.sketch.line({ points: [[60, 60], [90, 60]], infer: false }, meta(ops, "another")));
    for (const line of ["l1", "l2"]) must(ops.sketch.constraintHorizontalVertical({ line }, meta(ops, "level")));
    const d = must(ops.sketch.dimension({ entities: ["l1", "l2"], value: -10 }, meta(ops, "between them"))).feature!;
    const apart = () => end(ops, "l2", "start")[1] - end(ops, "l1", "start")[1], side = Math.sign(apart());
    const measured = () => view(ops).constraints.find((c) => c.kind.kind === "point_line_distance")!.kind;
    expect(measured()).toMatchObject({ point: "l1.start", curve: "l2" });
    must(ops.amend(d, { entities: ["l2", "l1"], value: 12 }, meta(ops, "the other way")));
    expect(measured()).toMatchObject({ point: "l2.start", curve: "l1" });
    expect(apart()).toBeCloseTo(12 * side, 6);
  });

  // An amend measures from another point on the side the point stands on also when a later step made the dimension a
  // reference or deleted it, and right at the smallest distance that has a side.
  it("keeps its side when a later step makes it a reference or deletes it", () => {
    const amended = (value: number, later?: (ops: PilotCadOps, dimension: string) => void) => {
      const ops = open();
      must(ops.sketch.point({ point: [0, 0], connect: false }, meta(ops, "a point")));
      must(ops.sketch.point({ point: [20, 12], connect: false }, meta(ops, "a free one")));
      must(ops.sketch.point({ point: [2, 30], connect: false }, meta(ops, "another")));
      must(ops.sketch.constraintFix({ entities: ["p1", "p3"] }, meta(ops, "the two held")));
      const d = must(ops.sketch.dimension({ entities: ["p1", "p2"], type: "horizontal", value: -20 }, meta(ops, "to the left"))).feature!;
      if (value !== -20) must(ops.amend(d, { value: Math.abs(value) }, meta(ops, "nearer")));
      later?.(ops, last(ops).id);
      must(ops.amend(d, { entities: ["p3", "p2"], value: 15 }, meta(ops, "from the other")));
      expect(view(reopened(ops)).points).toEqual(view(ops).points);
      return at(ops, "p2")[0];
    };
    expect(amended(-20)).toBeCloseTo(-13, 6);
    expect(amended(-20, (ops, constraint) => must(ops.sketch.toggleDriven({ constraint }, meta(ops, "a reference"))))).toBeCloseTo(-13, 6);
    expect(amended(-20, (ops, id) => must(ops.sketch.delete({ entities: [id] }, meta(ops, "deleted"))))).toBeCloseTo(-13, 6);
    // Where a later step takes what it measures from, nothing is left to tell a side by: the amend lands all the same.
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [30, 5]], infer: false }, meta(ops, "a line")));
    must(ops.sketch.point({ point: [12, 20], connect: false }, meta(ops, "a point")));
    must(ops.sketch.point({ point: [40, 20], connect: false }, meta(ops, "another")));
    const d = must(ops.sketch.dimension({ entities: ["p1", "p2"], type: "horizontal", value: -9 }, meta(ops, "between them"))).feature!;
    must(ops.sketch.delete({ entities: ["l1", "p2"] }, meta(ops, "the line and the second point gone")));
    for (const entities of [["l1", "p1"], ["origin", "p2"]]) must(ops.amend(d, { entities, value: 7 }, meta(ops, "from what goes later")));
  });

  // The side of a dimension that stands at 0.000001 mm, where a distance has no side yet, is the one its step records,
  // as at zero.
  it("keeps the side it has at the smallest distance", () => {
    for (const value of [0, 0.000001, 0.000002]) {
      const ops = open();
      must(ops.sketch.point({ point: [0, 12], connect: false }, meta(ops, "a point")));
      must(ops.sketch.constraintFix({ entities: ["p1"] }, meta(ops, "held")));
      must(ops.sketch.point({ point: [25, 18], connect: false }, meta(ops, "a free one")));
      const d = must(ops.sketch.dimension({ entities: ["origin", "p2"], type: "horizontal", value: -20 }, meta(ops, "to the left"))).feature!;
      must(ops.amend(d, { value }, meta(ops, "next to nothing")));
      must(ops.amend(d, { entities: ["p1", "p2"], value: 5 }, meta(ops, "from the other")));
      expect(at(ops, "p2")[0], String(value)).toBeCloseTo(-5, 6);
    }
  });

  // An amend that names nothing the dimension measures (its text, a type that says the same, the two lines the other
  // way round) leaves what it measures, whatever the drawing would say by now: which of the two angles two lines make,
  // and the distance between two that are no longer parallel.
  it("measures the same after an amend that names nothing it measures", () => {
    let text: readonly number[] | undefined;
    const opening = (...changes: Record<string, unknown>[]) => {
      const ops = open();
      must(ops.sketch.line({ points: [[0, 0], [30, 0]], infer: false, connect: false }, meta(ops, "a line")));
      must(ops.sketch.constraintFix({ entities: ["l1"] }, meta(ops, "held")));
      must(ops.sketch.line({ points: [[0, 0], [20, 14]], infer: false, connect: true }, meta(ops, "one from its start")));
      const d = must(ops.sketch.dimension({ entities: ["l1", "l2"], value: 30 }, meta(ops, "their angle"))).feature!;
      for (const change of changes) must(ops.amend(d, change as never, meta(ops, "amended")));
      expect(view(reopened(ops)).points).toEqual(view(ops).points);
      text = last(ops).textAt;
      const [a, b] = [end(ops, "l2", "start"), end(ops, "l2", "end")];
      return (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
    };
    for (const more of [{ text_at: [10, 5] }, { type: "angle" }, { entities: ["l2", "l1"] }, { type: "Angle", text_at: [10, 5] }]) {
      expect(opening({ value: 120 }, more), JSON.stringify(more)).toBeCloseTo(120, 6);
      expect(opening({ value: "120 deg", ...more }), JSON.stringify(more)).toBeCloseTo(120, 6);
    }
    expect(text).toEqual([10, 5]);
    expect(opening({ value: 120 }, { reading: "supplement" })).toBeCloseTo(60, 6);

    // An expression of a length would be no angle's.
    for (const value of [15, "3 * 5 mm"]) {
      const ops = open();
      must(ops.sketch.line({ points: [[0, 0], [30, 0]], infer: false, connect: false }, meta(ops, "a line")));
      must(ops.sketch.constraintFix({ entities: ["l1"] }, meta(ops, "held")));
      must(ops.sketch.line({ points: [[0, 20], [30, 24]], infer: false, connect: false }, meta(ops, "another")));
      const parallel = must(ops.sketch.constraintParallel({ a: "l1", b: "l2" }, meta(ops, "parallel"))).feature!;
      const d = must(ops.sketch.dimension({ entities: ["l1", "l2"], value }, meta(ops, "between them"))).feature!;
      must(ops.retract(parallel, meta(ops, "no longer parallel")));
      const before = view(ops).points;
      for (const change of [{ text_at: [5, 5] }, { if_redundant: "driven" }]) {
        must(ops.amend(d, change as never, meta(ops, "nothing it measures")));
        expect(last(ops)).toMatchObject({ kind: { kind: "point_line_distance", value: 15 }, textAt: [5, 5] });
        expect(view(ops).points).toEqual(before);
      }
    }
  });

  // A dimension step that fails since the point it names was joined to another is mended by any amend of it, its text
  // or value among them, on the side it records unless the amend sends a value, which is read from where the point
  // stands.
  it("mends a dimension whose point was joined to another", () => {
    const changes = [[{ text_at: [5, 5] }], [{ entities: ["origin", "l2.start"] }], [{ entities: ["l2.start", "origin"] }], [{ entities: ["origin", "l1.end"] }], [{ type: "horizontal" }], [{ if_redundant: "driven" }], [{ value: 28 }, 28], [{ value: 28, text_at: [5, 5] }, 28], [{ value: -28 }, -28]] as const;
    for (const typed of [30, "s", -30, "-s"]) for (const [change, x = typed === 30 || typed === "s" ? 30 : -30] of changes) {
      const ops = open();
      if (typeof typed === "string") must(ops.execute("parameters.add", { name: "s", expression: "30" }, meta(ops, "a size")));
      must(ops.sketch.line({ points: [[0, 0], [20, 5]], infer: false }, meta(ops, "a line")));
      const second = must(ops.sketch.line({ points: [[23, 5], [40, 15]], infer: false }, meta(ops, "one a little off its end"))).feature!;
      const d = must(ops.sketch.dimension({ entities: ["origin", "l2.start"], type: "horizontal", value: typed as number }, meta(ops, "to its start"))).feature!;
      must(ops.amend(second, { points: [[20, 5], [40, 15]] }, meta(ops, "joined")));
      const status = () => ops.getState().steps.find((s) => s.stepId === d)!.status;
      expect(status()).toBe("failed");
      must(ops.amend(d, change as never, meta(ops, "amended")));
      expect(status(), JSON.stringify([typed, change])).toBe("ok");
      expect(end(ops, "l1", "end")[0], JSON.stringify([typed, change])).toBeCloseTo(x, 6);
      expect(end(reopened(ops), "l1", "end")).toEqual(end(ops, "l1", "end"));
    }
  });

  // With type auto the text's place still says which way a point and a circle are measured, as for two points, and
  // leaves the points it measures where the axis stays.
  it("takes the axis from the text's place with type auto", () => {
    const ops = open();
    must(ops.sketch.circleCenter({ center: [0, 0], radius: 5 }, meta(ops, "a circle")));
    must(ops.sketch.constraintFix({ entities: ["c1.center"] }, meta(ops, "held")));
    must(ops.sketch.point({ point: [30, 20], connect: false }, meta(ops, "a point")));
    const d = must(ops.sketch.dimension({ entities: ["c1", "p1"], value: 25, text_at: [15, 10] }, meta(ops, "between them"))).feature!;
    expect(last(ops).kind).toMatchObject({ kind: "point_circle_distance", value: 25 });
    expect(last(ops).kind).not.toHaveProperty("axis");
    must(ops.amend(d, { text_at: [15, -40] }, meta(ops, "below both")));
    expect(last(ops)).toMatchObject({ kind: { kind: "point_circle_distance", axis: "horizontal" }, textAt: [15, -40] });

    // Two points are read as they stand now: a text between them, above or below, keeps the horizontal distance that has moved
    // one past where it was drawn, and one across from them is a straight distance.
    for (const [text_at, kind] of [[[-10, 33], "distance_x"], [[-10, 3], "distance"]] as const) {
      const moved = open();
      must(moved.sketch.point({ point: [0, 0], connect: false }, meta(moved, "a point")));
      must(moved.sketch.constraintFix({ entities: ["p1"] }, meta(moved, "held")));
      must(moved.sketch.point({ point: [20, 12], connect: false }, meta(moved, "another")));
      const m = must(moved.sketch.dimension({ entities: ["p1", "p2"], value: -20, text_at: [10, 30] }, meta(moved, "turned over"))).feature!;
      expect(at(moved, "p2")).toEqual([expect.closeTo(-20, 6), expect.closeTo(12, 6)]);
      must(moved.amend(m, { text_at }, meta(moved, "its text")));
      expect(last(moved).kind.kind, JSON.stringify(text_at)).toBe(kind);
      if (kind === "distance_x") expect(at(moved, "p2")).toEqual([expect.closeTo(-20, 6), expect.closeTo(12, 6)]);
      // An amend that leaves the text leaves the way it measures too.
      for (const [change, value] of [[{ value: 25 }, 25], [{ value: 8 }, 8], [{ entities: ["p1", "p2"] }, 8], [{ if_redundant: "driven" }, 8]] as const) {
        must(moved.amend(m, change as never, meta(moved, "not its text")));
        expect(last(moved).kind, JSON.stringify([text_at, change])).toMatchObject({ kind, value });
      }
      expect(view(reopened(moved)).points).toEqual(view(moved).points);
    }
    // So are a corner of a body and the middles of two lines, which read a text's place by a rule of their own.
    const base = new PilotCadOps(kernel, solver), plate = box(base).extrude.feature!;
    must(base.sketch.create({ plane: "XY" }, meta(base, "a second sketch")));
    const corner = { vertex: { step: plate, role: "side:l2|side:l3|top" } }, p = must(base.sketch.point({ point: [60, 42], connect: false }, meta(base, "a point"))).created!.points[0]!;
    const c = must(base.sketch.dimension({ entities: [corner, p], value: -20, text_at: [50, 60] } as never, meta(base, "turned over"))).feature!;
    must(base.amend(c, { text_at: [30, 63] }, meta(base, "its text")));
    expect(last(base).kind.kind).toBe("distance_x");
    expect(at(base, p)).toEqual([expect.closeTo(20, 6), expect.closeTo(42, 6)]);
    const middles = open();
    for (const points of [[[-5, 0], [5, 0]], [[15, 12], [25, 12]]] as [number, number][][]) must(middles.sketch.line({ points, infer: false, connect: false }, meta(middles, "a line")));
    must(middles.sketch.constraintFix({ entities: ["l1"] }, meta(middles, "held")));
    const between = must(middles.sketch.dimension({ entities: ["mid:l1", "mid:l2"], value: -20, text_at: [10, 30] }, meta(middles, "turned over"))).feature!, stood = view(middles).points;
    must(middles.amend(between, { text_at: [-10, 20] }, meta(middles, "its text")));
    expect(last(middles)).toMatchObject({ kind: { kind: "distance_x", value: 20 }, textAt: [-10, 20] });
    expect(view(middles).points).toEqual(stood);
    // Read another way, it keeps the side it stands on along that.
    const turned = open();
    for (const point of [[-20, 30], [10, 5]] as [number, number][]) must(turned.sketch.point({ point, connect: false }, meta(turned, "a point")));
    const t = must(turned.sketch.dimension({ entities: ["p1", "p2"], value: -19, text_at: [20, 5] }, meta(turned, "along y, turned over"))).feature!;
    expect(last(turned).kind.kind).toBe("distance_y");
    must(turned.amend(t, { text_at: [-5, 0] }, meta(turned, "below both")));
    expect(last(turned).kind.kind).toBe("distance_x");
    expect(at(turned, "p2")[0] - at(turned, "p1")[0]).toBeCloseTo(19, 6);

    // Straight before and after: the point the step recorded stays, though its name went to another one.
    const parted = open();
    must(parted.sketch.line({ points: [[5, 5], [25, 17]], infer: false }, meta(parted, "a line")));
    const second = must(parted.sketch.line({ points: [[25, 17], [70, 40]], infer: false }, meta(parted, "one from its end"))).feature!;
    must(parted.sketch.point({ point: [90, 80] }, meta(parted, "a point")));
    const e = must(parted.sketch.dimension({ entities: ["l2.start", "p1"], value: 60 }, meta(parted, "apart"))).feature!;
    must(parted.amend(second, { points: [[30, 25], [70, 40]] }, meta(parted, "parted")));
    const before = view(parted).points;
    must(parted.amend(e, { text_at: [55, 50] }, meta(parted, "its text")));
    expect(last(parted)).toMatchObject({ kind: { kind: "distance" }, textAt: [55, 50] });
    expect(view(parted).points).toEqual(before);
  });

  // An amend that leaves the dimension at zero, whatever its value, ends: as a reference between points drawn level, or
  // while a later step holds it at zero.
  it("amends a dimension that stays at zero", () => {
    const ops = open();
    must(ops.sketch.point({ point: [10, 5] }, meta(ops, "a point")));
    must(ops.sketch.point({ point: [10, 30] }, meta(ops, "another, level with it")));
    const d = must(ops.sketch.dimension({ entities: ["p1", "p2"], type: "horizontal", value: 20 }, meta(ops, "apart"))).feature!;
    must(ops.amend(d, { driven: true }, meta(ops, "a reference")));
    expect(last(ops)).toMatchObject({ driven: true, kind: { value: 0 } });

    const held = open();
    must(held.sketch.point({ point: [0, 0] }, meta(held, "a point")));
    must(held.sketch.point({ point: [20, 12] }, meta(held, "another")));
    const e = must(held.sketch.dimension({ entities: ["p1", "p2"], type: "horizontal", value: 20 }, meta(held, "apart"))).feature!;
    must(held.sketch.toggleDriven({ constraint: last(held).id }, meta(held, "a reference")));
    must(held.sketch.toggleDriven({ constraint: last(held).id, value: 0 }, meta(held, "at zero")));
    must(held.amend(e, { type: "vertical", value: 5 }, meta(held, "along the other axis")));
    expect(last(held).kind).toMatchObject({ kind: "distance_y", value: 0 });
  });

  // A line named for its start is held parallel to the axis it is measured to, as in a new dimension, and the start
  // named for the line leaves it free.
  it("holds a line parallel once the whole line is measured to an axis", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[5, 10], [25, 10]], infer: false }, meta(ops, "a line")));
    must(ops.sketch.line({ points: [[5, 40], [25, 44]], infer: false }, meta(ops, "another")));
    const level = must(ops.sketch.constraintHorizontalVertical({ line: "l2" }, meta(ops, "the other level"))).feature!;
    const d = must(ops.sketch.dimension({ entities: ["l1.start", "x"], value: 10 }, meta(ops, "its start"))).feature!;
    const parallels = () => view(ops).constraints.filter((c) => c.kind.kind === "parallel").length;
    must(ops.amend(d, { entities: ["l1", "x"], value: 15 }, meta(ops, "the line")));
    // Nothing says how long the line is or where along the axis, so the solve may grow it a little as it turns level.
    expect(end(ops, "l1", "start")).toEqual([expect.closeTo(5, 0), expect.closeTo(15, 6)]);
    expect(end(ops, "l1", "end")).toEqual([expect.closeTo(25, 0), expect.closeTo(15, 6)]);
    // Its text alone leaves the record as it is, also once an earlier step holds the line level, which a new dimension would see.
    must(ops.amend(level, { line: "l1" }, meta(ops, "the measured one level")));
    must(ops.amend(d, { text_at: [1, 2] }, meta(ops, "its text")));
    expect(parallels()).toBe(1);
    must(ops.amend(d, { entities: ["l1.start", "x"] }, meta(ops, "its start again")));
    expect(parallels()).toBe(0);
    // With its other end held the line cannot be, as in a new dimension: refused, not left to the start alone.
    const held = open();
    must(held.sketch.line({ points: [[5, 10], [25, 10]], infer: false }, meta(held, "a line")));
    must(held.sketch.constraintFix({ entities: ["l1.end"] }, meta(held, "its end held")));
    const e = must(held.sketch.dimension({ entities: ["l1.start", "x"], value: 15 }, meta(held, "its start"))).feature!;
    refused(held.amend(e, { entities: ["l1", "x"], value: 20 }, meta(held, "the line")), "BadParams");
    expect(end(held, "l1", "start")[1]).toBeCloseTo(15, 6);
  });

  // An amend whose side has no place for the point is refused and moves nothing, and a negative value takes it to the
  // other side.
  it("refuses a distance its side has no place for", () => {
    const ops = open();
    must(ops.sketch.point({ point: [5, 0] }, meta(ops, "a point")));
    must(ops.sketch.point({ point: [1, 0] }, meta(ops, "another")));
    must(ops.sketch.constraintFix({ entities: ["p1", "p2"] }, meta(ops, "both held")));
    must(ops.sketch.point({ point: [20, 12] }, meta(ops, "a free one")));
    must(ops.sketch.dimension({ entities: ["p1", "p3"], type: "distance", value: 20 }, meta(ops, "on a circle about the first")));
    const d = must(ops.sketch.dimension({ entities: ["origin", "p3"], type: "horizontal", value: -10 }, meta(ops, "to the left"))).feature!, before = at(ops, "p3");
    // The circle ends at x = -15 on the left, and 20 left of the second point is -19.
    expect(refused(ops.amend(d, { entities: ["p2", "p3"], value: 20 }, meta(ops, "from the second")), "BadParams").what).toContain("no place for it on the side it stands on now; a negative value takes the other side");
    expect(at(ops, "p3")).toEqual(before);
    must(ops.amend(d, { entities: ["p2", "p3"], value: -20 }, meta(ops, "to the right")));
    expect(at(ops, "p3")[0]).toBeCloseTo(21, 6);
    // And back from there, to 20 left of the origin.
    expect(refused(ops.amend(d, { entities: ["origin", "p3"], value: -20 }, meta(ops, "to the left")), "BadParams").what).toContain("no place for it on the other side of where it stands now; a positive value keeps the side it is on");
    expect(at(ops, "p3")[0]).toBeCloseTo(21, 6);
  });

  // An amend lands on the side its value says or is refused, whichever way the solver goes: a value alone, or with a
  // text, is turned over where the solver takes it past that side, and one that neither way lands there is refused,
  // unless a later step has taken what the dimension holds.
  it("lands on the side its value says, whichever way the solver goes", () => {
    const design = (third: boolean, first: number) => {
      const ops = open();
      for (const point of [[10, 5], third ? [20, 10] : [-20, 10], ...(third ? [[1, 15]] : [])]) must(ops.sketch.point({ point: point as [number, number], connect: false }, meta(ops, "a point")));
      if (third) must(ops.sketch.constraintFix({ entities: ["p3"] }, meta(ops, "held")));
      const d = must(ops.sketch.dimension({ entities: ["origin", "p2"], type: "horizontal", value: first }, meta(ops, "from the origin"))).feature!, own = last(ops).id;
      must(ops.sketch.dimension({ entities: ["p1", "p2"], type: "horizontal", value: -15 }, meta(ops, "turned over from the first")));
      return { ops, d, own, x: () => at(ops, "p2")[0] };
    };
    // It stands at 5. The solver takes 20 to -20 and -20 to 20 as they are recorded first.
    for (const more of [{}, { text_at: [1, 2] }, { type: "distance_x" }]) for (const value of [20, -20]) {
      const { ops, d, x } = design(false, -5);
      expect(x()).toBeCloseTo(5, 6);
      must(ops.amend(d, { value, ...more } as never, meta(ops, "amended")));
      expect(x(), JSON.stringify([value, more])).toBeCloseTo(value, 6);
      expect(ops.foldedSteps().find((s) => s.stepId === d)!.params["value"]).toBe(value);
      expect(view(reopened(ops)).points).toEqual(view(ops).points);
    }
    // To -7 it finds no way.
    for (const more of [{}, { text_at: [1, 2] }]) {
      const { ops, d, x } = design(false, -5);
      expect(refused(ops.amend(d, { value: -7, ...more } as never, meta(ops, "amended")), "BadParams").what).toContain("the solver finds no place for it on the other side of where it stands now");
      expect(x()).toBeCloseTo(5, 6);
    }
    // From the third point at 1, it stands at -20 and ends at 6 both ways.
    const { ops, d, own, x } = design(true, 20);
    expect(x()).toBeCloseTo(-20, 6);
    expect(refused(ops.amend(d, { entities: ["p3", "p2"], value: 5 } as never, meta(ops, "from the third")), "BadParams").what).toContain("the solver finds no place for it on the side it stands on now");
    expect(x()).toBeCloseTo(-20, 6);
    must(ops.amend(d, { entities: ["p3", "p2"], value: -5 } as never, meta(ops, "across")));
    expect(x()).toBeCloseTo(6, 6);
    // Once a later step has taken the dimension, no side is its own.
    must(ops.sketch.delete({ entities: [own] } as never, meta(ops, "gone")));
    for (const value of [9, -9]) must(ops.amend(d, { value }, meta(ops, "amended")));
  });

  // A distance taken to zero and on to another size keeps the side it had before, or is turned over from it, whatever
  // else the amends send.
  it("keeps the side it had through zero", () => {
    const design = (first: number | string) => {
      const ops = open();
      must(ops.execute("parameters.add", { name: "s", expression: "5" }, meta(ops, "a size")));
      for (const point of [[10, 5], [-20, 10]] as [number, number][]) must(ops.sketch.point({ point, connect: false }, meta(ops, "a point")));
      const d = must(ops.sketch.dimension({ entities: ["origin", "p2"], type: "horizontal", value: first as number }, meta(ops, "from the origin"))).feature!;
      must(ops.sketch.dimension({ entities: ["p1", "p2"], type: "horizontal", value: -15 }, meta(ops, "turned over from the first")));
      expect(at(ops, "p2")[0]).toBeCloseTo(5, 6);
      return { ops, d };
    };
    const turned: Record<string, unknown> = { entities: ["p2", "origin"] };
    for (const first of [-5, "-s"]) for (const zero of [[{ value: 0 }], [{ value: 0, text_at: [3, 3] }], [{ value: 0 }, { value: 0 }], [{ value: 0 }, { text_at: [3, 3] }], [{ ...turned, value: 0 }]]) for (const value of [20, -20]) {
      for (const more of [{}, { text_at: [1, 2] }, turned, { type: "distance_x" }]) {
        const { ops, d } = design(first), said = JSON.stringify([first, zero, value, more]);
        for (const change of zero) must(ops.amend(d, change as never, meta(ops, "to zero")));
        expect(at(ops, "p2")[0], said).toBeCloseTo(0, 6);
        const saved = reopened(ops);
        must(saved.amend(d, { value, ...more } as never, meta(saved, "and on")));
        expect(at(saved, "p2")[0], said).toBeCloseTo(value, 6);
      }
    }
    // Taken there by an amend that measures something else, or by one that wrote no size yet.
    const anew = open();
    for (const points of [[[-25, 5], [-20, -30]], [[-20, -30], [25, -20]]] as [number, number][][]) must(anew.sketch.line({ points, infer: false, connect: false }, meta(anew, "a line")));
    const n = must(anew.sketch.dimension({ entities: ["origin", "l2.end"], type: "distance", value: 20 }, meta(anew, "from the origin"))).feature!;
    must(anew.amend(n, { value: 0, entities: ["l1.end", "origin"] }, meta(anew, "to zero from elsewhere")));
    must(anew.amend(n, { value: 5 }, meta(anew, "and on")));
    expect(end(anew, "l1", "end")).toEqual([expect.closeTo((-20 * 5) / Math.hypot(20, 30), 6), expect.closeTo((-30 * 5) / Math.hypot(20, 30), 6)]);
    for (const [change, x] of [[{ value: "5" }, -5], [{ value: 5 }, -5], [{ value: -5 }, 5], [{ value: "5", entities: ["p2", "p1"] }, -5], [{ value: 5, entities: ["p2", "p1"] }, -5], [{ value: -5, entities: ["p2", "p1"] }, 5]] as const) {
      const before = open();
      for (const point of [[30, 5], [0, 40]] as [number, number][]) must(before.sketch.point({ point, connect: false }, meta(before, "a point")));
      must(before.sketch.constraintFix({ entities: ["p2"] }, meta(before, "held")));
      const d = must(before.sketch.dimension({ entities: ["origin", "p1"], type: "horizontal", value: -20 }, meta(before, "to the left"))).feature!;
      must(before.amend(d, { value: 0 }, meta(before, "to zero")));
      const old = savedBefore(before, "sideAt");
      must(old.amend(d, change as never, meta(old, "and on")));
      expect(at(old, "p1")[0], JSON.stringify(change)).toBeCloseTo(x, 6);
    }
    // By its formula too.
    const { ops, d } = design("-s");
    must(ops.execute("parameters.change", { name: "s", expression: "0" }, meta(ops, "to zero")));
    expect(at(ops, "p2")[0]).toBeCloseTo(0, 6);
    must(ops.amend(d, { value: 20 }, meta(ops, "and on")));
    expect(at(ops, "p2")[0]).toBeCloseTo(20, 6);
  });

  // A straight distance and one to a line made much smaller leave the point where it was from its reference, whatever
  // else the amend sends, and turn it over for a negative value.
  it("keeps its side when it is made much smaller", () => {
    for (const more of [{}, { text_at: [1, 2] }, { entities: ["p1", "p2"] }]) for (const value of [10, 8, 6, 5, 4, 3, 2, 1, -5, -3]) {
      const ops = open();
      for (const point of [[0, 0], [60, 45], [0, 80]] as [number, number][]) must(ops.sketch.point({ point, connect: false }, meta(ops, "a point")));
      must(ops.sketch.constraintFix({ entities: ["p1"] }, meta(ops, "held")));
      const d = must(ops.sketch.dimension({ entities: ["entities" in more ? "p3" : "p1", "p2"], type: "distance", value: "entities" in more ? 70 : 75 }, meta(ops, "between them"))).feature!;
      must(ops.amend(d, { value, ...more } as never, meta(ops, "much smaller")));
      const [x, y] = at(ops, "p2"), said = JSON.stringify([value, more, x, y]);
      expect(Math.hypot(x, y), said).toBeCloseTo(Math.abs(value), 6);
      expect((60 * x + 45 * y) * Math.sign(value), said).toBeGreaterThan(0);
      expect(view(reopened(ops)).points, said).toEqual(view(ops).points);
    }
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [40, 30]], infer: false }, meta(ops, "a line")));
    must(ops.sketch.constraintFix({ entities: ["l1"] }, meta(ops, "held")));
    must(ops.sketch.point({ point: [-20, 60], connect: false }, meta(ops, "a point")));
    const d = must(ops.sketch.dimension({ entities: ["l1", "p1"], value: 60 }, meta(ops, "from the line"))).feature!;
    const across = () => (40 * at(ops, "p1")[1] - 30 * at(ops, "p1")[0]) / 50;
    // Once started at its size it is so for each later one, and turned over from there and back.
    for (const value of [5, 3, 1, 50, 2, -2, 4, -4]) {
      const side = Math.sign(across());
      must(ops.amend(d, { value }, meta(ops, "another size")));
      expect(across(), String(value)).toBeCloseTo(side * value, 6);
    }
    expect(view(reopened(ops)).points).toEqual(view(ops).points);
  });

  // The middle of a free line amended to another size is on the side the value says, turned over before or not, and also
  // once a later step has broken the line. A record that starts it at the size moves the line as it is.
  it("takes a free line along with its middle", () => {
    for (const turns of [0, 1]) for (const value of [15, 6, 4.6, 2, -2, -4.6, -30]) for (const more of [{}, { text_at: [1, 2] }]) {
      const ops = open(), mid = middle(ops, [[-10, -30], [-30, 40]], false);
      const d = must(ops.sketch.dimension({ entities: [mid, "y"], value: 21 }, meta(ops, "to the axis"))).feature!;
      for (let i = 0; i < turns; i++) must(ops.amend(d, { value: -21 }, meta(ops, "turned over")));
      const x = () => (end(ops, "l1", "start")[0] + end(ops, "l1", "end")[0]) / 2, was = x(), said = JSON.stringify([turns, value, more]);
      must(ops.amend(d, { value, ...more } as never, meta(ops, "amended")));
      expect(x(), said).toBeCloseTo((was / 21) * value, 6);
      expect(view(reopened(ops)).points, said).toEqual(view(ops).points);
      const saved = savedPlaced(ops);
      expect([0, 1].map((i) => end(saved, "l1", "end")[i]! - end(saved, "l1", "start")[i]!), said).toEqual([expect.closeTo(-20, 6), expect.closeTo(70, 6)]);
      expect(Math.abs(end(saved, "l1", "start")[0] + end(saved, "l1", "end")[0]) / 2, said).toBeCloseTo(Math.abs(value), 6);
    }
    const ops = open();
    must(ops.sketch.line({ points: [[20, -10], [40, 30]], infer: false }, meta(ops, "a line")));
    const mid = middle(ops, [[40, 10], [0, 0]], true), d = must(ops.sketch.dimension({ entities: ["l1.end", mid], type: "horizontal", value: 0 }, meta(ops, "over it"))).feature!;
    must(ops.amend(d, { value: 4.4 }, meta(ops, "beside it")));
    must(ops.sketch.break({ curve: "l2", at: [10, 2.5] } as never, meta(ops, "broken")));
    const [was] = end(ops, "l1", "end");
    must(ops.amend(d, { value: -18.7 }, meta(ops, "across")));
    expect((end(ops, "l1", "end")[0] - 20) * (was - 20)).toBeLessThan(0);
  });
  // An amend that turns over a distance to the middle of a held line moves the end that can move, and leaves the line
  // where it is held.
  it("turns the free end over from the middle of a held line", () => {
    const ops = open(), mid = middle(ops, [[0, -5], [-30, 0]], true);
    must(ops.sketch.line({ points: [[0, 15], [15, -5]], infer: false, connect: false }, meta(ops, "a line")));
    const d = must(ops.sketch.dimension({ entities: ["l2.start", mid], type: "distance", value: 20 }, meta(ops, "from its middle"))).feature!;
    const run = () => [end(ops, "l2", "start")[0] + 15, end(ops, "l2", "start")[1] + 2.5] as const, [x, y] = run();
    let side = 1;
    for (const value of [-20, 5, -5, 0, 12]) {
      must(ops.amend(d, { value }, meta(ops, "amended")));
      side *= value < 0 ? -1 : 1;
      const now = run();
      expect(Math.hypot(...now), String(value)).toBeCloseTo(Math.abs(value), 6);
      // Each replay starts from where the line was drawn, so within a few degrees of the way it stood.
      if (value) expect((side * (x * now[0] + y * now[1])) / 20 / Math.abs(value), String(value)).toBeGreaterThan(0.99);
      expect([end(ops, "l1", "start"), end(ops, "l1", "end")]).toEqual([[0, -5], [-30, 0]]);
      expect(view(reopened(ops)).points).toEqual(view(ops).points);
    }
    // Held at one end it turns about that; a record that starts it at the size moves its other end across alone.
    for (const value of [15, 4, -4, -30]) {
      const ops = open(), mid = middle(ops, [[-10, -30], [-30, 40]], false);
      must(ops.sketch.constraintFix({ entities: ["l1.start"] }, meta(ops, "one end held")));
      const d = must(ops.sketch.dimension({ entities: [mid, "y"], value: 21 }, meta(ops, "to the axis"))).feature!, was = Math.sign(end(ops, "l1", "start")[0] + end(ops, "l1", "end")[0]);
      must(ops.amend(d, { value }, meta(ops, "amended")));
      expect(end(ops, "l1", "start"), String(value)).toEqual([-10, -30]);
      expect((end(ops, "l1", "end")[0] - 10) / 2, String(value)).toBeCloseTo(was * value, 6);
      const saved = savedPlaced(ops);
      expect(end(saved, "l1", "start"), String(value)).toEqual([-10, -30]);
      expect(end(saved, "l1", "end")[1], String(value)).toBeCloseTo(40, 6);
      expect(Math.abs(end(saved, "l1", "end")[0] - 10) / 2, String(value)).toBeCloseTo(Math.abs(value), 6);
    }
    // Measured to its own end, half the line keeps its way or turns over.
    for (const entities of [["mid:l1", "l1.end"], ["l1.end", "mid:l1"]]) {
      const half = open();
      must(half.sketch.line({ points: [[-6, -22], [-17, -9]], infer: false }, meta(half, "a line")));
      const h = must(half.sketch.dimension({ entities, type: "distance", value: 7 }, meta(half, "half of it"))).feature!;
      const way = () => [0, 1].map((i) => (end(half, "l1", "end")[i]! - end(half, "l1", "start")[i]!) / 2);
      for (const value of [-6.2, 1.8, 12, -3]) {
        const [x, y] = way();
        must(half.amend(h, { value }, meta(half, "amended")));
        expect(Math.hypot(...way()), String(value)).toBeCloseTo(Math.abs(value), 6);
        expect((x! * way()[0]! + y! * way()[1]!) * value, String(value)).toBeGreaterThan(0);
      }
    }
  });

  // The side of a middle whose line a later step broke.
  it("keeps the side of a middle whose line was broken", () => {
    const ops = open(), mid = middle(ops, [[15, 20], [-30, -5]], false);
    must(ops.sketch.line({ points: [[-5, -15], [-25, 20]], infer: false, connect: false }, meta(ops, "a line")));
    const d = must(ops.sketch.dimension({ entities: [mid, "l2"], value: 20 }, meta(ops, "to it"))).feature!;
    const [s, e] = [end(ops, "l1", "start"), end(ops, "l1", "end")], point = view(ops).constraints.map((c) => c.kind).find((k) => k.kind === "point_line_distance")!.point;
    must(ops.sketch.break({ curve: "l1", at: [(3 * s[0] + e[0]) / 4, (3 * s[1] + e[1]) / 4] } as never, meta(ops, "broken")));
    // From the line's right-hand side, as it is drawn upwards.
    const right = () => { const [a, b, p] = [end(ops, "l2", "start"), end(ops, "l2", "end"), at(ops, point)]; return ((p[0] - a[0]) * (b[1] - a[1]) - (p[1] - a[1]) * (b[0] - a[0])) / Math.hypot(b[0] - a[0], b[1] - a[1]); };
    let side = Math.sign(right());
    for (const change of [{ value: 2 }, { value: -2 }, { value: 9, text_at: [0, 0] }, { value: -9, if_redundant: "driven" }, { value: 1 }]) {
      must(ops.amend(d, change as never, meta(ops, "amended")));
      side *= Math.sign(change.value);
      expect(right(), JSON.stringify(change)).toBeCloseTo(side * Math.abs(change.value), 6);
    }
    // Moved to the middle of another line that was broken, it has that one's side.
    for (const [change, x] of [[{}, 41], [{ value: 30 }, 30], [{ value: -30 }, -30]] as const) {
      const ops = open();
      for (const x of [-40, 40]) must(ops.sketch.line({ points: [[x, 0], [x, 20]], infer: false, connect: false }, meta(ops, "an upright line")));
      must(ops.sketch.line({ points: [[30, 5], [50, 5]], infer: false, connect: false }, meta(ops, "one across the right one")));
      const d = must(ops.sketch.dimension({ entities: ["origin", "mid:l1"], type: "horizontal", value: 41 }, meta(ops, "to the left one"))).feature!;
      must(ops.sketch.break({ curve: "l2", at: [40, 2] } as never, meta(ops, "the right one broken")));
      must(ops.amend(d, { entities: ["origin", "mid:l2"], ...change } as never, meta(ops, "to the right one")));
      for (const z of [ops, reopened(ops)]) {
        const point = view(z).constraints.map((c) => c.kind).find((k) => k.kind === "distance_x")!.b;
        expect(at(z, point)[0], JSON.stringify(change)).toBeCloseTo(x, 6);
      }
    }
  });


  // An amend that leaves out the value of a turned over dimension is tried on both sides, as one that sends it is.
  it("tries the other side for a value it keeps", () => {
    const amended = (value: { value?: number }) => {
      const ops = open();
      must(ops.sketch.slotCenterToCenter({ p0: [10, 0], p1: [30, 20], width: 6 }, meta(ops, "a slot")));
      const p = must(ops.sketch.point({ point: [70, 60], connect: false }, meta(ops, "a point"))).created!.points[0]!;
      const d = must(ops.sketch.dimension({ entities: ["origin", p], type: "horizontal", value: -8 }, meta(ops, "to the left"))).feature!;
      must(ops.amend(d, { entities: ["l1", "p4"], ...value }, meta(ops, "the slot's width")));
      return view(ops).points;
    };
    expect(amended({})).toEqual(amended({ value: 8 }));
  });

  // An amend that leaves a value of another kind behind (an angle's text on what is a length then) is refused and
  // changes nothing.
  it("refuses an amend whose kept value is of another kind", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[5, 5], [25, 17]], infer: false }, meta(ops, "a line")));
    const d = must(ops.sketch.dimension({ entities: ["l1"], type: "angle", value: "45 deg" } as never, meta(ops, "an angle"))).feature!, before = view(ops).points;
    const r = ops.amend(d, { type: "auto" }, meta(ops, "a length"));
    expect(r).toMatchObject({ ok: false, error: { what: expect.stringContaining("expected a length, got an angle") } });
    expect(view(ops).points).toEqual(before);
    must(ops.amend(d, { type: "auto", value: 20 }, meta(ops, "a length of 20")));
    expect(Math.hypot(end(ops, "l1", "end")[0] - end(ops, "l1", "start")[0], end(ops, "l1", "end")[1] - end(ops, "l1", "start")[1])).toBeCloseTo(20, 6);
  });

  // A value and a text sent together land where the value alone does, also where the sketch has no solution for the
  // dimension decided anew.
  it("takes a text along where the dimension has no solution decided anew", () => {
    const amended = (change: Record<string, unknown>) => {
      const ops = open();
      must(ops.sketch.slotCenterToCenter({ p0: [25.5, -3.4], p1: [0.6, -9.9], width: 4.4 }, meta(ops, "a slot")));
      const d = must(ops.sketch.dimension({ entities: ["mid:l2", "p2"], type: "distance", value: -10.3 }, meta(ops, "along its side"))).feature!;
      const old = savedBefore(ops, "flipAnew");
      must(old.amend(d, { value: -20.6, ...change }, meta(old, "turned over")));
      expect(view(reopened(old)).points).toEqual(view(old).points);
      return view(old).points;
    };
    expect(amended({ text_at: [1, 2] })).toEqual(amended({}));
    // With type auto too, where only the points as they stand say the way it measures.
    const slot = (change: Record<string, unknown>) => {
      const ops = open();
      must(ops.sketch.slotCenterToCenter({ p0: [-2.5, -22.2], p1: [-28.8, 5.8], width: 11 }, meta(ops, "a slot")));
      const d = must(ops.sketch.dimension({ entities: ["p5", "p1"], value: -5, text_at: [0, -15] }, meta(ops, "across its end"))).feature!;
      must(ops.amend(d, { text_at: [10, -10] }, meta(ops, "its text")));
      must(ops.amend(d, { value: -21.9, ...change }, meta(ops, "turned over")));
      return view(ops).points;
    };
    expect(slot({ text_at: [-5, 15] })).toEqual(slot({}));
    // A turned-over distance that only a slot closed up to nothing can hold is refused (closedUp; the kernel's solver finds
    // that it contradicts the rest).
    const flat = open();
    must(flat.sketch.slotCenterToCenter({ p0: [-20, -25], p1: [-5, 10], width: 7 }, meta(flat, "a slot")));
    expect(refused(flat.sketch.dimension({ entities: ["p1", "p2"], value: -28, text_at: [0, -15] }, meta(flat, "along its side")), "BadParams").what).toContain(view(flat).report.solver === "planegcs" ? "shrinking a curve to nothing" : "over-constrain");
    // And the text itself moves, also when the record is kept for the rest.
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [20, 12]], infer: false }, meta(ops, "a line")));
    const d = must(ops.sketch.dimension({ entities: ["l1.start", "l1.end"], type: "horizontal", value: -15, text_at: [3, 4] }, meta(ops, "turned over"))).feature!;
    for (const change of [{ text_at: [1, 2] }, { text_at: [5, 6], value: 9 }]) {
      must(ops.amend(d, change as never, meta(ops, "its text")));
      expect(last(ops).textAt).toEqual(change.text_at);
    }
  });

  // A distance to a corner or an axis that is projected into the sketch goes on driving at zero once a value edit has
  // turned it over, as one between drawn points does.
  it("drives a distance to a projected point at zero", () => {
    const base = new PilotCadOps(kernel, solver), plate = box(base).extrude.feature!;
    must(base.sketch.create({ plane: "XY" }, meta(base, "a second sketch")));
    for (const [from, target] of [[{ vertex: { step: plate, role: "side:l2|side:l3|top" } }, [40, 30]], [{ axis: "Z" }, [0, 0]]] as const) {
      for (const redundant of [{}, { if_redundant: "driven" }]) for (const first of [20, -20]) {
        const p = must(base.sketch.point({ point: [70, 30] }, meta(base, "a point"))).created!.points[0]!;
        const d = must(base.sketch.dimension({ entities: [from, p], type: "distance", value: first, ...redundant } as never, meta(base, "to it"))).feature!;
        const away = () => Math.hypot(at(base, p)[0] - target[0], at(base, p)[1] - target[1]);
        for (const value of [-20, 0, 6]) {
          must(base.amend(d, { value }, meta(base, String(value))));
          expect(away(), `${JSON.stringify([from, redundant, first])} ${value}`).toBeCloseTo(Math.abs(value), 6);
          expect(last(base).driven ?? false).toBe(false);
        }
        expect(view(reopened(base)).points).toEqual(view(base).points);
        for (let i = 0; i < 5; i++) must(base.undo(meta(base, "the next one")));
      }
    }
  });

  // A dimension turned over opens as it stands, whichever two things of a drawing it measures and whichever of them the
  // flip moves.
  it("opens as it stands, whichever points and lines were turned over", () => {
    const wrong: string[] = [];
    let landed = 0;
    for (const held of [[], ["l1"], ["l2"]]) {
      const ops = open();
      must(ops.sketch.line({ points: [[2, 3], [42, 8]], infer: false }, meta(ops, "a line")));
      must(ops.sketch.line({ points: [[10, 30], [30, 34]], infer: false }, meta(ops, "another")));
      for (const e of held) must(ops.sketch.constraintFix({ entities: [e] }, meta(ops, "held")));
      const things = ["l1", "l1.start", "l1.end", "mid:l1", "l2", "l2.end", "mid:l2", { axis: "X" }];
      for (const a of things) for (const b of things) for (const type of ["auto", "horizontal", "vertical", "distance"]) {
        if (a === b) continue;
        const made = ops.sketch.dimension({ entities: [a, b], type, value: -10 } as never, meta(ops, "turned over"));
        if (!made.ok) continue; // Parallel lines only, and nothing measured across a line's own points.
        landed++;
        if (canonical(view(reopened(ops)).points) !== canonical(view(ops).points)) wrong.push(`${JSON.stringify([a, b])} ${type}, ${held.join() || "none"} held`);
        must(ops.undo(meta(ops, "the next one")));
      }
    }
    expect(wrong).toEqual([]);
    expect(landed).toBeGreaterThan(300);
  });

  // Every design that is saved opens again: a formula recorded negated, for the side its dimension is on, is one an
  // expression may be.
  it("refuses a formula that is too long or too deep once it is negated", () => {
    const ops = open();
    const [a, b] = [[0, 0], [20, 12]].map((point) => must(ops.sketch.point({ point: point as [number, number] }, meta(ops, "a point"))).created!.points[0]!) as [string, string];
    const d = must(ops.sketch.dimension({ entities: [a, b], text_at: [10, 30], value: -20 }, meta(ops, "turned over"))).feature!;
    const before = ops.getState().revision;
    let depth = 1;
    while (evaluateField(`${"(".repeat(depth + 1)}15${")".repeat(depth + 1)}`, "length", () => ({ error: "none" })).ok) depth++;
    for (const value of ["15".padEnd(4094), `${"(".repeat(depth)}15${")".repeat(depth)}`]) {
      for (const text of [{}, { text_at: [12, 32] }]) refused(ops.amend(d, { value, ...text }, meta(ops, "too much")), "BadParams");
    }
    expect(ops.getState().revision).toBe(before);
    must(ops.amend(d, { value: "15".padEnd(4093), text_at: [12, 32] }, meta(ops, "the longest there is")));
    expect(at(ops, b)[0]).toBeCloseTo(-15, 9);
    expect(view(reopened(ops)).points).toEqual(view(ops).points);
  });

  // A design saved with a turned over distance that is zero opens as it was: the second side goes onto the first, which
  // stays where it is.
  it("puts the second side onto the first at zero, with neither held", () => {
    const zero = (first: [number, number][], second: [number, number], made: Record<string, unknown>) => {
      const ops = open();
      const from = first.length === 1 ? must(ops.sketch.point({ point: first[0]! }, meta(ops, "a point"))).created!.points[0]! : must(ops.sketch.line({ points: first, infer: false }, meta(ops, "a line"))).created!.curves[0]!;
      const to = must(ops.sketch.point({ point: second }, meta(ops, "another"))).created!.points[0]!;
      const d = must(ops.sketch.dimension({ entities: [from, to], ...made, value: -20 } as never, meta(ops, "turned over"))).feature!;
      must(ops.amend(d, { value: 0 }, meta(ops, "together")));
      return view(ops).points.filter((p) => p.id !== "origin").map((p) => p.pos.map((x) => Math.round(x * 1e6) / 1e6));
    };
    expect(zero([[5, 5]], [45, 9], { type: "horizontal" })).toEqual([[5, 5], [5, 9]]);
    expect(zero([[5, 5]], [9, 45], { type: "vertical" })).toEqual([[5, 5], [9, 5]]);
    expect(zero([[1, 1], [41, 1]], [20, 13], {})).toEqual([[1, 1], [41, 1], [20, 1]]);
    const [a, b] = zero([[5, 5]], [45, 5], { type: "distance" });
    expect(a).toEqual(b);
    // Also when it may become a reference: it can drive.
    expect(zero([[5, 5]], [45, 5], { type: "distance", if_redundant: "driven" })).toEqual([a, b]);
  });

  // A design saved before 2026-12-24 with a turned over straight distance at zero opens as it stood: as the reference
  // it asked to be, so what is built on the point keeps its size, or failed; it goes on so when it is amended, an amend
  // that would make it fail is refused, and one of the step that fails mends it by the rules since.
  it("opens a straight distance at zero as it was saved", () => {
    const saved = (redundant: Record<string, unknown>, wide = 10) => {
      const ops = open();
      must(ops.execute("parameters.add", { name: "w", expression: "10 mm" }, meta(ops, "a width")));
      const a = must(ops.sketch.point({ point: [5, 5] }, meta(ops, "a point"))).created!.points[0]!;
      const b = must(ops.sketch.point({ point: [45, 5] }, meta(ops, "one beside it"))).created!.points[0]!;
      const d = must(ops.sketch.dimension({ entities: [a, b], type: "distance", value: -20, ...redundant } as never, meta(ops, "turned over"))).feature!;
      must(ops.amend(d, { value: "w" }, meta(ops, "as wide as w")));
      expect(at(ops, b)[0]).toBeCloseTo(-5, 6);
      const old = reopened(savedBefore(ops, "flipAnew"), { edit: (text) => text.replaceAll('"10 mm"', `"${wide} mm"`) });
      const width = (mm: number) => must(old.execute("parameters.change", { name: "w", expression: `${mm} mm` }, meta(old, `${mm} wide`)));
      const amend = (params: Record<string, unknown>) => old.amend(d, params, meta(old, "amended"));
      return { old, width, amend, apart: (x = old) => at(x, b)[0] - at(x, a)[0], status: () => old.getState().steps.find((s) => s.stepId === d)!.status };
    };
    const reference = saved({ if_redundant: "driven" });
    expect(reference.apart()).toBeCloseTo(-10, 6);
    reference.width(0);
    expect(reference.apart()).toBeCloseTo(40, 6);
    must(reference.amend({ text_at: [20, 9] }));
    expect(reference.apart()).toBeCloseTo(40, 6);
    expect(reference.apart(reopened(reference.old))).toBeCloseTo(40, 6);
    reference.width(7);
    expect(reference.apart()).toBeCloseTo(-7, 6);
    must(reference.amend({ value: 0 }));
    expect(reference.apart()).toBeCloseTo(40, 6);
    expect(reference.apart(reopened(reference.old))).toBeCloseTo(40, 6);
    // Turned over and back again it is on the side it was drawn on in between, where nothing else tells its age.
    reference.width(7);
    for (const [value, x] of [["-w", 7], ["-w", -7]] as const) {
      must(reference.amend({ value }));
      expect(reference.apart()).toBeCloseTo(x, 6);
    }
    reference.width(0);
    expect(reference.apart()).toBeCloseTo(40, 6);
    expect(reference.apart(reopened(reference.old))).toBeCloseTo(40, 6);
    // One that did not ask to be a reference had failed: an amend or a width that would make it fail is refused, and one
    // saved at zero opens failed.
    const holds = saved({});
    for (const change of [{ value: 0 }, { value: 0, text_at: [20, 9] }]) refused(holds.amend(change), "BadParams");
    refused(holds.old.execute("parameters.change", { name: "w", expression: "0 mm" }, meta(holds.old, "0 mm wide")), "BadParams");
    expect(holds.apart()).toBeCloseTo(-10, 6);
    const failed = saved({}, 0);
    expect(failed.status()).toBe("failed");
    must(failed.amend({ text_at: [20, 9] }));
    expect(failed.status()).toBe("ok");
    expect(failed.apart()).toBeCloseTo(0, 6);
    failed.width(6);
    expect(Math.abs(failed.apart())).toBeCloseTo(6, 6);
    // Measured anew, it is by the rules since.
    const anew = saved({});
    must(anew.amend({ type: "horizontal", value: 6 }));
    must(anew.amend({ type: "distance", value: -4 }));
    must(anew.amend({ value: 0 }));
    expect(anew.apart()).toBeCloseTo(0, 6);
  });

  // A schema that rules out a negative value by `type` alone refuses calls that land: two points measure their distance
  // whatever the type says of a length.
  it("lets a type that is ignored go with a negative distance, as its description does", () => {
    const fits = new Ajv2020({ strict: false }).compile(must(describeCommand("sketch.dimension")).params as object);
    const ops = open();
    must(ops.sketch.point({ point: [0, 0] }, meta(ops, "a point")));
    must(ops.sketch.point({ point: [20, 0] }, meta(ops, "another")));
    const entities = ops.sketches().at(-1)!.points.slice(-2).map((p) => p.id);
    const call = { entities, type: "length", value: -15 } as const;
    expect(fits(call)).toBe(true);
    must(ops.sketch.dimension(call as never, meta(ops, "turned over")));
    expect(ops.sketches().at(-1)!.points.at(-1)!.pos[0]).toBeCloseTo(-15, 9);
    must(ops.sketch.line({ points: [[0, 40], [30, 40]], infer: false }, meta(ops, "a line")));
    expect(refused(ops.sketch.dimension({ entities: ["l1"], type: "length", value: -15 }, meta(ops, "negative")), "BadParams").what).toContain("never negative");
  });

  // A design saved while the log kept `type` as it was typed opens with the geometry it had, and an amend reads the
  // word in any case.
  it("opens a design saved with the type in another case as it was, and amends it", () => {
    const saved = (ops: PilotCadOps, type: string) => savedWith(ops, { type });
    const round = open();
    must(round.sketch.circleCenter({ center: [0, 0], radius: 5 }, meta(round, "a circle")));
    must(round.sketch.dimension({ entities: ["c1"], type: "diameter", value: "20 mm" }, meta(round, "its diameter")));
    const circle = saved(round, "Angle");
    expect(circle.getState().steps.at(-1)).toMatchObject({ command: "sketch.dimension", status: "ok" });
    expect(view(circle).curves.find((c) => c.id === "c1")).toMatchObject({ r: 10 });

    // An angle's expression is read by the word the step holds, so the amend sends the type with it.
    const lines = open();
    must(lines.sketch.line({ points: [[0, 0], [20, 0]], infer: false }, meta(lines, "a line")));
    must(lines.sketch.line({ points: [[0, 0], [20, 15]], infer: false }, meta(lines, "a slanted one")));
    const turn = must(lines.sketch.dimension({ entities: ["l1", "l2"], type: "angle", value: 45 }, meta(lines, "their angle"))).feature!;
    const angle = saved(lines, "Angle");
    must(angle.amend(turn, { type: "Angle", value: "30 deg" }, meta(angle, "less")));
    expect((last(angle).kind as { value: number }).value).toBeCloseTo(Math.PI / 6, 9);

    const pair = open();
    must(pair.sketch.point({ point: [0, 0] }, meta(pair, "a point")));
    must(pair.sketch.point({ point: [20, 12] }, meta(pair, "another")));
    const [a, b] = pair.sketches().at(-1)!.points.slice(-2).map((p) => p.id) as [string, string];
    const d = must(pair.sketch.dimension({ entities: [a, b], text_at: [10, 30], value: -20 }, meta(pair, "along x, turned over"))).feature!;
    const again = saved(pair, "Auto");
    expect(again.foldedSteps().at(-1)!.params).toMatchObject({ type: "Auto" });
    must(again.amend(d, { value: 15, text_at: [40, 6] }, meta(again, "along y")));
    expect(again.sketches().at(-1)!.points.at(-1)!.pos[1]).toBeCloseTo(15, 9);
  });

  // A design saved with a word sketch.dimension now refuses opens with the dimension it had, and its value can still be
  // amended, while an amend that sends such a word is refused as a call is.
  it("opens a design saved with a word it did not know, and amends it", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [30, 40]], infer: false }, meta(ops, "a slanted line")));
    const dim = must(ops.sketch.dimension({ entities: ["l1"], value: 50 }, meta(ops, "its length"))).feature!;
    const again = savedWith(ops, { type: "chord", orientation: "diagonal" });
    expect(again.foldedSteps().at(-1)!.params).toMatchObject({ type: "chord", orientation: "diagonal" });
    expect(last(again).kind).toMatchObject({ kind: "length", value: 50 });
    must(again.amend(dim, { value: 60 }, meta(again, "longer")));
    expect(last(again).kind).toMatchObject({ kind: "length", value: 60 });
    expect(refused(again.amend(dim, { type: "chrod" }, meta(again, "a word it does not know")), "BadParams").what).toContain("/type must be one of auto, distance");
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
      expect(ops.foldedSteps().at(-1)!.params["type"], "recorded as the schema spells it").toBe("arc_length");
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

// Upstream an_arc_length_of_nothing_is_refused_like_a_radius_of_nothing and
// a_radius_of_nothing_is_refused_on_an_arc_a_hair_long (#35313): the solver met such a length by closing the arc's sweep,
// so both its ends sat on one point while the sketch said solved.
describe("an arc dimensioned to nothing", () => {
  const arc = (end: [number, number]): PilotCadOps => {
    const ops = open();
    must(ops.sketch.arcCenterPoint({ center: [50, 30], start: [54, 30], end }, meta(ops, "an arc")));
    return ops;
  };

  it("refuses an arc length of nothing or of a hair, new or edited", () => {
    for (const value of [0, 1e-7]) {
      const ops = arc([50, 34]);
      const before = canonical(view(ops).points);
      expect(refused(ops.sketch.dimension({ entities: ["a1"], type: "arc_length", value }, meta(ops, "nothing")), "BadParams").what).toContain("shrinking a curve to nothing");
      expect(canonical(view(ops).points)).toBe(before);
      const step = must(ops.sketch.dimension({ entities: ["a1"], type: "arc_length", value: 6 }, meta(ops, "6 long"))).feature!;
      const at6 = canonical(view(ops).points);
      refused(ops.amend(step, { value }, meta(ops, "edited to nothing")), "BadParams");
      expect(canonical(view(ops).points)).toBe(at6);
    }
  });

  it("still takes a short arc length that is no point", () => {
    const ops = arc([50, 34]);
    must(ops.sketch.dimension({ entities: ["a1"], type: "arc_length", value: 0.001 }, meta(ops, "a micrometre")));
    expect((last(ops).kind as { value: number }).value).toBe(0.001);
  });

  it("refuses a radius of nothing on an arc a hair long", () => {
    const ops = arc([54 - 2e-8, 30.0004]);
    expect(refused(ops.sketch.dimension({ entities: ["a1"], type: "radius", value: 1e-7 }, meta(ops, "no radius")), "BadParams").what).toContain("shrinking a curve to nothing");
  });

  it("opens a design saved with one as it was", () => {
    const ops = arc([50, 34]);
    must(ops.sketch.dimension({ entities: ["a1"], type: "arc_length", value: 6 }, meta(ops, "6 long")));
    const old = reopened(ops, { edit: (text) => text.replaceAll('"value":6', '"value":0') });
    expect(last(old).kind).toMatchObject({ kind: "arc_length", value: 0 });
  });
});
