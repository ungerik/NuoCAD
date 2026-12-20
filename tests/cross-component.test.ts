// Step A2 of docs/plans/2026-11-18-extensions-mesh-assemblies.md, the part that needs no placements (owner, 2026-12-20):
// a step in one component reads and changes the geometry of another (decision 40), and component.delete keeps the steps
// other components still use (decision 41, reference counting), with a warning naming them. Every component sits once at
// its parent's origin until A1, so a reference across components needs no transform yet.

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import { expectClose, kernel, meta, must, solver } from "./support.js";

function box(ops: PilotCadOps, x0: number, y0: number, w: number, d: number, h: number, name: string): { sketch: string; extrude: string } {
  const sk = must(ops.sketch.create({ plane: "XY" }, meta(ops, `${name} sketch`))).feature;
  must(ops.sketch.rectangleTwoPoint({ p0: [x0, y0], p1: [x0 + w, y0 + d] }, meta(ops, `${name} rect`)));
  must(ops.sketch.finish({}, meta(ops, `${name} finish`)));
  const ex = must(ops.solid.extrude({ sketch: sk, distance: h, name }, meta(ops, `${name} extrude`)));
  return { sketch: sk, extrude: ex.feature };
}

const body = (ops: PilotCadOps, name: string) => ops.getState().bodies.find((b) => b.name === name);

/** A motor in a component of its own (a 40 × 40 × 30 block and a loose connector), and a bracket in the root sketched on
 *  the motor's top face: the case STEP import needs, with an extrude standing in for the imported body. */
function motorAndBracket() {
  const ops = new PilotCadOps(kernel, solver);
  const motor = must(ops.component.create({ name: "Motor" }, meta(ops, "motor component"))).component!;
  const housing = box(ops, 0, 0, 40, 40, 30, "Housing");
  const connector = box(ops, 60, 0, 10, 10, 5, "Connector");
  must(ops.component.activate({ component: "root" }, meta(ops, "back to root")));
  const bracketSketch = must(ops.sketch.create({ plane: { face: { step: housing.extrude, role: "top" } } }, meta(ops, "bracket on the motor"))).feature;
  must(ops.sketch.rectangleTwoPoint({ p0: [5, 5], p1: [35, 15] }, meta(ops, "bracket outline")));
  must(ops.sketch.finish({}, meta(ops, "bracket finish")));
  const bracket = must(ops.solid.extrude({ sketch: bracketSketch, distance: 4, name: "Bracket" }, meta(ops, "bracket"))).feature;
  return { ops, motor, housing, connector, bracketSketch, bracket };
}

describe("references across components (A2)", () => {
  it("builds a root part on a face of another component's body, and follows an amend of that body", () => {
    const { ops, motor, housing, bracketSketch } = motorAndBracket();
    expect(ops.sketches().find((s) => s.stepId === bracketSketch)?.component).toBeUndefined();
    const bracket = body(ops, "Bracket")!;
    expect(bracket.component).toBeUndefined();
    expect(body(ops, "Housing")!.component).toBe(motor);
    expectClose(bracket.measures.volume_mm3!, 30 * 10 * 4, 1e-6);
    expectClose(bracket.measures.bbox.min[2], 30, 1e-6);

    // A taller motor: the bracket on its top face rises with it.
    must(ops.amend(housing.extrude, { distance: 45 }, meta(ops, "taller motor")));
    expectClose(body(ops, "Bracket")!.measures.bbox.min[2], 45, 1e-6);
    expect(ops.getState().conflicts).toEqual([]);

    const cold = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry));
    expectClose(cold.getState().bodies.find((b) => b.name === "Bracket")!.measures.bbox.min[2], 45, 1e-6);
  });

  it("fillets another component's body from the root: the body stays in its component", () => {
    const { ops, motor, housing } = motorAndBracket();
    const before = body(ops, "Housing")!.measures.volume_mm3!;
    must(ops.solid.fillet({ edges: { all: housing.extrude }, radius: 2 }, meta(ops, "round the motor from the root")));
    const after = body(ops, "Housing")!;
    expect(after.component).toBe(motor);
    expect(after.measures.volume_mm3!).toBeLessThan(before);
  });

  it("projects another component's edge into a root sketch", () => {
    const { ops, housing } = motorAndBracket();
    const sk = must(ops.sketch.create({ plane: "XY" }, meta(ops, "root sketch"))).feature;
    const projected = must(ops.sketch.project({ refs: [{ face: { step: housing.extrude, role: "bottom" } }] }, meta(ops, "project the motor's footprint")));
    expect(projected.created?.curves.length).toBe(4);
    must(ops.sketch.finish({}, meta(ops, "finish")));
    must(ops.solid.extrude({ sketch: sk, distance: 3, name: "Footprint" }, meta(ops, "footprint")));
    expectClose(body(ops, "Footprint")!.measures.volume_mm3!, 40 * 40 * 3, 1e-6);
  });
});

describe("component.delete by reference counting (A2, decision 41)", () => {
  it("keeps the steps a root part uses, deletes the rest, and warns naming the root", () => {
    const { ops, motor, housing, connector, bracketSketch } = motorAndBracket();
    // A fillet in the motor's component after the bracket was sketched: nothing outside uses it.
    must(ops.component.activate({ component: motor }, meta(ops, "motor again")));
    const lateFillet = must(ops.solid.fillet({ edges: { all: connector.extrude }, radius: 1 }, meta(ops, "round the connector"))).feature;
    must(ops.component.activate({ component: "root" }, meta(ops, "root again")));

    const del = must(ops.component.delete({ component: motor }, meta(ops, "delete the motor")));
    // The component's create step, and the housing's sketch (create, rectangle, finish) and extrude.
    expect(del.kept).toEqual(expect.arrayContaining([motor, housing.sketch, housing.extrude]));
    expect(del.kept).toHaveLength(5);
    expect(del.users).toEqual(["root"]);
    expect(del.features).toEqual(expect.arrayContaining([connector.sketch, connector.extrude, lateFillet]));
    expect(del.warnings.join("\n")).toMatch(/5 steps of the deleted component stay in the history because `Untitled` still uses them/);

    const st = ops.getState();
    expect(st.components).toBeUndefined();
    expect(st.bodies.map((b) => b.name)).toEqual(["Bracket"]);
    expect(st.steps.find((s) => s.stepId === housing.extrude)?.status).toBe("ok");
    expect(st.steps.find((s) => s.stepId === connector.extrude)?.status).toBe("retracted");
    expect(st.steps.find((s) => s.stepId === lateFillet)?.status).toBe("retracted");
    expect(st.steps.find((s) => s.stepId === bracketSketch)?.status).toBe("ok");
    expectClose(body(ops, "Bracket")!.measures.volume_mm3!, 30 * 10 * 4, 1e-6);

    // A cold replay gives the same design and the same kept steps.
    const cold = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry));
    expect(cold.getState().bodies.map((b) => b.name)).toEqual(["Bracket"]);
    expect(cold.getState().steps.find((s) => s.stepId === housing.extrude)?.status).toBe("ok");
    expect(cold.getState().steps.find((s) => s.stepId === connector.extrude)?.status).toBe("retracted");

    // Undo brings the motor back whole.
    must(ops.undo(meta(ops, "undo the delete")));
    expect(ops.getState().bodies.map((b) => b.name).sort()).toEqual(["Bracket", "Connector", "Housing"]);
  });

  it("keeps a step that shaped the body before the root part read it, and drops one after", () => {
    const ops = new PilotCadOps(kernel, solver);
    const motor = must(ops.component.create({ name: "Motor" }, meta(ops, "motor"))).component!;
    const housing = box(ops, 0, 0, 40, 40, 30, "Housing");
    // A cut in the motor's component before the root reads its face: the root reads the cut body.
    const slotSketch = must(ops.sketch.create({ plane: "XY" }, meta(ops, "slot"))).feature;
    must(ops.sketch.rectangleTwoPoint({ p0: [-5, 15], p1: [10, 25] }, meta(ops, "slot rect")));
    must(ops.sketch.finish({}, meta(ops, "slot fin")));
    const slot = must(ops.solid.extrude({ sketch: slotSketch, distance: 30, operation: "cut" }, meta(ops, "slot cut"))).feature;
    must(ops.component.activate({ component: "root" }, meta(ops, "root")));
    const sk = must(ops.sketch.create({ plane: "XY" }, meta(ops, "root sketch"))).feature;
    must(ops.sketch.project({ refs: [{ face: { step: housing.extrude, role: "bottom" } }] }, meta(ops, "project")));
    must(ops.sketch.finish({}, meta(ops, "finish")));
    must(ops.solid.extrude({ sketch: sk, distance: 3, name: "Shadow" }, meta(ops, "shadow")));
    const shadow = body(ops, "Shadow")!.measures.volume_mm3!;
    // A second cut after the root's read.
    must(ops.component.activate({ component: motor }, meta(ops, "motor again")));
    const late = must(ops.solid.extrude({ sketch: slotSketch, distance: 5, operation: "cut" }, meta(ops, "late cut"))).feature;
    must(ops.component.activate({ component: "root" }, meta(ops, "root again")));

    const del = must(ops.component.delete({ component: motor }, meta(ops, "delete")));
    expect(del.kept).toEqual(expect.arrayContaining([housing.extrude, slotSketch, slot]));
    expect(del.kept).not.toContain(late);
    expectClose(body(ops, "Shadow")!.measures.volume_mm3!, shadow, 1e-6);
  });

  it("lets a kept step be amended after the delete: the root part still follows it", () => {
    const { ops, motor, housing } = motorAndBracket();
    must(ops.component.delete({ component: motor }, meta(ops, "delete the motor")));
    must(ops.amend(housing.extrude, { distance: 45 }, meta(ops, "taller motor, through the history")));
    expect(ops.getState().bodies.map((b) => b.name)).toEqual(["Bracket"]);
    expectClose(body(ops, "Bracket")!.measures.bbox.min[2], 45, 1e-6);
  });

  it("counts again on every replay: retracting the last user lets the kept steps go", () => {
    const { ops, motor, housing, bracketSketch, bracket } = motorAndBracket();
    const del = must(ops.component.delete({ component: motor }, meta(ops, "delete the motor")));
    expect(del.kept).toContain(housing.extrude);
    must(ops.retract(bracket, meta(ops, "drop the bracket")));
    must(ops.retract(bracketSketch, meta(ops, "drop its sketch")));
    const st = ops.getState();
    expect(st.steps.find((s) => s.stepId === housing.extrude)?.status).toBe("retracted");
    expect(st.bodies).toEqual([]);
  });

  it("deletes the whole tree, with no warning, when nothing outside uses it", () => {
    const ops = new PilotCadOps(kernel, solver);
    const motor = must(ops.component.create({ name: "Motor" }, meta(ops, "motor"))).component!;
    const housing = box(ops, 0, 0, 40, 40, 30, "Housing");
    must(ops.component.activate({ component: "root" }, meta(ops, "root")));
    box(ops, 100, 0, 10, 10, 10, "Elsewhere");
    const del = must(ops.component.delete({ component: motor }, meta(ops, "delete")));
    expect(del.kept).toBeUndefined();
    expect(del.warnings.filter((w) => /stay in the history/.test(w))).toEqual([]);
    expect(ops.getState().steps.find((s) => s.stepId === housing.extrude)?.status).toBe("retracted");
  });
});
