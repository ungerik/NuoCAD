// Faults found where the eight sketch packages meet (TODOS.md "Sketch packages: where the merged features collide"),
// each pinned by the calls that showed it, made through PilotCadOps as an agent would. Expected values are upstream's
// (solidcraft crates/engine/src/cmd/sketch_modify.rs, crates/sketch/src/solver.rs) where upstream has them.

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import { curveRolePoint, resolvePoint, type SketchArc } from "../src/sketch/model.js";
import { expectClose, kernel, meta, must, solver } from "./support.js";

function open(): PilotCadOps {
  const ops = new PilotCadOps(kernel, solver);
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
  return ops;
}

const view = (ops: PilotCadOps) => ops.sketches().at(-1)!;
/** The open sketch as a model, for the model's own helpers. */
const model = (ops: PilotCadOps) => ({ points: view(ops).points.map((p) => ({ ...p, pos: [...p.pos] as [number, number] })), curves: [...view(ops).curves], constraints: [...view(ops).constraints], counters: {} }) as never;
const arc = (ops: PilotCadOps, id: string) => view(ops).curves.find((c) => c.id === id) as SketchArc;
/** Where `<curve>.<role>` is: the point the role names, as a constraint or a Break naming it would find it. */
const at = (ops: PilotCadOps, ref: string) => {
  const id = resolvePoint(model(ops), ref);
  expect(id, ref).not.toBeNull();
  return view(ops).points.find((p) => p.id === id)!.pos;
};

/** A clockwise centre-point arc about the origin from [10, 0] round through [0, −10] to [0, 10] (three quarters). */
function clockwiseArc(ops: PilotCadOps): void {
  must(ops.sketch.arcCenterPoint({ center: [0, 0], start: [10, 0], end: [0, 10], clockwise: true }, meta(ops, "a clockwise arc")));
  expect(arc(ops, "a1").reversed).toBe(true);
}

describe("clockwise arcs cut into pieces keep their direction", () => {
  // Upstream remove_piece swaps only the curves' `kind` when the piece that keeps the id is the one removed
  // (sketch_modify.rs remove_piece, "The original curve keeps its id"): `reversed` stays with the id, so `a1.start` is
  // still where the arc was drawn from.
  it("Trim of the piece at a clockwise arc's end keeps the arc clockwise, its start where it was drawn from", () => {
    const ops = open();
    clockwiseArc(ops);
    must(ops.sketch.line({ points: [[-20, -5], [20, -5]] }, meta(ops, "a line across it")));
    must(ops.sketch.trim({ curve: "a1", at: [0, 10] }, meta(ops, "trim the piece at its end")));
    expect(arc(ops, "a1").reversed).toBe(true);
    expectClose(at(ops, "a1.start"), [10, 0], 1e-6);
    expectClose(at(ops, "a1.end"), [-Math.sqrt(75), -5], 1e-6); // the cut, on the line
    // The arc's own start point keeps its name: it is still the start.
    expect(curveRolePoint(arc(ops, "a1"), "start")).toBe("a1.start");
    expect(view(ops).report.status).toBe("ok");
  });

  // NuoCAD's: upstream split_at builds the new pieces with `reversed: false` (sketch_modify.rs split_at's `push`), so a
  // clockwise arc broken in two has one piece running clockwise and one anticlockwise. Here each piece runs the way the
  // arc was drawn: the pieces join end to start as a counter-clockwise arc's do.
  it("Break of a clockwise arc leaves both pieces clockwise, joined end to start", () => {
    const ops = open();
    clockwiseArc(ops);
    must(ops.sketch.break({ curve: "a1", points: [[0, -10]] }, meta(ops, "break it at the bottom")));
    expect(arc(ops, "a1").reversed).toBe(true);
    expect(arc(ops, "a2").reversed).toBe(true);
    expectClose(at(ops, "a2.start"), [10, 0], 1e-6); // where the arc was drawn from
    expectClose(at(ops, "a2.end"), [0, -10], 1e-6);
    expectClose(at(ops, "a1.start"), [0, -10], 1e-6);
    expectClose(at(ops, "a1.end"), [0, 10], 1e-6);
    expect(resolvePoint(model(ops), "a2.end")).toBe(resolvePoint(model(ops), "a1.start"));
  });

  // NuoCAD's, as Break: upstream offset_side adds the copy with add_arc, not reversed (sketch_modify.rs offset_side).
  it("an offset copy of a clockwise arc runs clockwise, its start beside the source's start", () => {
    const ops = open();
    clockwiseArc(ops);
    must(ops.sketch.offset({ curves: ["a1"], distance: 2 }, meta(ops, "offset it")));
    const copy = view(ops).curves.find((c) => c.id !== "a1" && c.type === "arc") as SketchArc;
    expect(copy.reversed).toBe(true);
    expectClose(at(ops, `${copy.id}.start`), [8, 0], 1e-6);
    expectClose(at(ops, `${copy.id}.end`), [0, 8], 1e-6);
  });

  // Upstream copy_through: `reversed: if flip { !cu.reversed } else { cu.reversed }`, so a mirrored copy's start is the
  // image of its source's start.
  it("a mirrored copy of an arc starts at the image of the arc's start", () => {
    for (const clockwise of [false, true]) {
      const ops = open();
      must(ops.sketch.line({ points: [[0, -20], [0, 20]] }, meta(ops, "the mirror line")));
      must(ops.sketch.arcCenterPoint({ center: [10, 0], start: [15, 0], end: [10, 5], clockwise }, meta(ops, "an arc")));
      const made = must(ops.sketch.mirror({ entities: ["a1"], line: "l1" }, meta(ops, "mirror it")));
      const copy = made.created!.curves[0]!;
      expect(arc(ops, copy).reversed, `clockwise: ${clockwise}`).toBe(!clockwise);
      expectClose(at(ops, `${copy}.start`), [-15, 0], 1e-6);
      expectClose(at(ops, `${copy}.end`), [-10, 5], 1e-6);
    }
  });
});
