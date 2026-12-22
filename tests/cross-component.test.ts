// Step A2 of docs/plans/2026-11-18-extensions-mesh-assemblies.md, the part that needs no placements (owner, 2026-12-20):
// a step in one component reads and changes the geometry of another (decision 62), and component.delete keeps the steps
// other components still use (decision 63, reference counting), with a warning naming them. Every component here sits
// once at its parent's origin: a reference across components takes no placement into account yet.

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import { REGISTRY, registerExtension } from "../src/ops/commands/index.js";
import { defineCommand, object, optional, text } from "../src/lib/sdk.js";
import { expectClose, kernel, meta, must, refused, solver } from "./support.js";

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

describe("component.delete by reference counting (A2, decision 63)", () => {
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

  // A frozen projection (sketch.project `frozen`) reads its source no more, so it keeps no step of the deleted component.
  it("keeps the motor for a linked projection of its face, not for a frozen one", () => {
    for (const frozen of [false, true]) {
      const ops = new PilotCadOps(kernel, solver);
      const motor = must(ops.component.create({ name: "Motor" }, meta(ops, "motor"))).component!;
      const housing = box(ops, 0, 0, 40, 40, 30, "Housing");
      must(ops.component.activate({ component: "root" }, meta(ops, "root")));
      const sk = must(ops.sketch.create({ plane: "XY" }, meta(ops, "root sketch"))).feature;
      must(ops.sketch.project({ refs: [{ face: { step: housing.extrude, role: "bottom" } }], frozen }, meta(ops, "the footprint")));
      must(ops.sketch.finish({}, meta(ops, "finish")));
      const del = must(ops.component.delete({ component: motor }, meta(ops, "delete the motor")));
      expect(del.kept?.includes(housing.extrude) ?? false).toBe(!frozen);
      expect(ops.sketches().find((s) => s.stepId === sk)!.curves).toHaveLength(4);
      expect(ops.getState().steps.every((s) => s.status === "ok" || s.status === "retracted")).toBe(true);
    }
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

  // Value: protects=a later component.delete of the only component that used the steps an earlier delete kept lets those
  // steps go (the housing's extrude retracted, no body left), with no warning, through a cold replay, and an undo of it
  // brings them back; fails_when=usedFromOutside counts a user that a later delete removes, so the kept steps stay in the
  // history for good with nothing using them; why_new=the test above releases the kept steps by retracting the user, not
  // by deleting its component; seam=none; no_claim=an undo of the first delete.
  it("lets the kept steps go when the component that used them is deleted too", () => {
    const ops = new PilotCadOps(kernel, solver);
    const motor = must(ops.component.create({ name: "Motor" }, meta(ops, "motor"))).component!;
    const housing = box(ops, 0, 0, 40, 40, 30, "Housing");
    const user = must(ops.component.create({ name: "Bracket part", parent: "root" }, meta(ops, "bracket part"))).component!;
    const sk = must(ops.sketch.create({ plane: { face: { step: housing.extrude, role: "top" } } }, meta(ops, "bracket on the motor"))).feature;
    must(ops.sketch.rectangleTwoPoint({ p0: [5, 5], p1: [35, 15] }, meta(ops, "outline")));
    must(ops.sketch.finish({}, meta(ops, "finish")));
    must(ops.solid.extrude({ sketch: sk, distance: 4, name: "Bracket" }, meta(ops, "bracket")));
    const first = must(ops.component.delete({ component: motor }, meta(ops, "delete the motor")));
    expect(first.kept).toContain(housing.extrude);
    expect(first.users).toEqual([user]);

    const second = must(ops.component.delete({ component: user }, meta(ops, "delete the bracket part")));
    expect(second.kept).toBeUndefined();
    expect(second.warnings.filter((w) => /stay in the history/.test(w))).toEqual([]);
    const check = (o: PilotCadOps) => {
      expect(o.getState().steps.find((s) => s.stepId === housing.extrude)?.status).toBe("retracted");
      expect(o.getState().bodies).toEqual([]);
    };
    check(ops);
    check(PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry)));

    must(ops.undo(meta(ops, "undo the second delete")));
    expect(ops.getState().steps.find((s) => s.stepId === housing.extrude)?.status).toBe("ok");
    expect(ops.getState().bodies.map((b) => b.name)).toEqual(["Bracket"]);
  });

  // Value: protects=a later delete of one of two users keeps what an earlier delete kept for the other (the root's
  // bracket still standing at z 30..34), and its warning does not name those steps again; fails_when=the later delete
  // counts the earlier delete's kept steps as its own and drops them or lists them; why_new=the test above has a single
  // user; seam=none; no_claim=two deletes of nested components.
  it("keeps what an earlier delete kept while another component still uses it", () => {
    const { ops, motor, housing } = motorAndBracket();
    const user = must(ops.component.create({ name: "Clip part", parent: "root" }, meta(ops, "clip part"))).component!;
    const sk = must(ops.sketch.create({ plane: { face: { step: housing.extrude, role: "top" } } }, meta(ops, "clip on the motor"))).feature;
    must(ops.sketch.rectangleTwoPoint({ p0: [5, 25], p1: [35, 35] }, meta(ops, "outline")));
    must(ops.sketch.finish({}, meta(ops, "finish")));
    must(ops.solid.extrude({ sketch: sk, distance: 2, name: "Clip" }, meta(ops, "clip")));
    const first = must(ops.component.delete({ component: motor }, meta(ops, "delete the motor")));
    expect([...first.users!].sort()).toEqual(["root", user].sort());

    const second = must(ops.component.delete({ component: user }, meta(ops, "delete the clip part")));
    expect(second.kept).toBeUndefined();
    expect(second.warnings.filter((w) => /stay in the history/.test(w))).toEqual([]);
    expect(ops.getState().steps.find((s) => s.stepId === housing.extrude)?.status).toBe("ok");
    expect(ops.getState().bodies.map((b) => b.name)).toEqual(["Bracket"]);
    expectClose(body(ops, "Bracket")!.measures.bbox.min[2], 30, 1e-6);
    expectClose(body(ops, "Bracket")!.measures.bbox.max[2], 34, 1e-6);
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

const V90 = { shape: "v", angle: 90, depth: 2 } as const;
/** The canvas a step inserted, as get_state shows it. */
const canvasOf = (ops: PilotCadOps, id: string) => ops.getState().canvases!.find((c) => c.id === id)!;
/** The params a step recorded in the log. */
const paramsOf = (ops: PilotCadOps, stepId: string) => (ops.entries().map((e) => e.entry).find((e) => e.kind === "op" && e.stepId === stepId) as { params: Record<string, unknown> }).params;

describe("references across components (A2): the rest", () => {
  // Value: protects=a sketch in the root, drawn on a face of another component's body, engraves that body by name from a
  // root that has no body of its own: the groove takes the V's closed form (4 mm² × 30 mm plus a cone split over the two
  // ends) and the body stays in its component, through a cold replay; fails_when=the engrave's "no body" guard or the
  // replay's sketch/target component check comes back, or the written body moves to the engraving component;
  // why_new=the A2 tests cover extrude, fillet, project and emboss across components, none engrave; seam=none;
  // no_claim=an engrave by `face` across components, or curved paths.
  it("engraves another component's body from a sketch in the root, the body staying in its component", () => {
    const ops = new PilotCadOps(kernel, solver);
    const part = must(ops.component.create({ name: "Part" }, meta(ops, "part"))).component!;
    const block = box(ops, 0, 0, 40, 30, 10, "Block");
    must(ops.component.activate({ component: "root" }, meta(ops, "root")));
    const path = must(ops.sketch.create({ plane: { face: { step: block.extrude, role: "top" } } }, meta(ops, "groove sketch"))).feature;
    must(ops.sketch.line({ points: [[5, 15], [35, 15]] }, meta(ops, "groove")));
    must(ops.sketch.finish({}, meta(ops, "finish")));
    const r = must(ops.execute("solid.engrave", { sketch: path, tool: V90, targets: ["Block"] }, meta(ops, "engrave the part from the root")));
    expect(r.evaluation.status).toBe("ok");
    const removed = 4 * 30 + (Math.PI * 2 * 2 * 2) / 3;
    expect(body(ops, "Block")!.component).toBe(part);
    expectClose(body(ops, "Block")!.measures.volume_mm3!, 40 * 30 * 10 - removed, 1e-6);
    expect(ops.getState().bodies.map((b) => b.name)).toEqual(["Block"]);

    const cold = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry));
    const coldBlock = cold.getState().bodies.find((b) => b.name === "Block")!;
    expect(coldBlock.component).toBe(part);
    expectClose(coldBlock.measures.volume_mm3!, 40 * 30 * 10 - removed, 1e-6);
  });

  // Value: protects=a component with no body of its own embosses a face of another component's body (a 10 × 10 square
  // raised 2 mm: +200 mm³) and drills a named body of another component (a flat 6 mm hole 5 deep: −π·9·5 mm³), while the
  // same calls naming no body or face are still refused Disabled there; fails_when=the cadops "no body" guards of emboss
  // or hole ignore `face`/`targets` again, or the written body moves to the body-less component; why_new=the existing
  // cross-component emboss and hole run from components that already hold a body (SheetSolid, SubPlate), so the guards'
  // new `face`/`targets` exemption was never reached; seam=none; no_claim=a deboss, or a hole by sketch points.
  it("embosses a face of another component's body and drills a named one from a component with no body", () => {
    const ops = new PilotCadOps(kernel, solver);
    const part = must(ops.component.create({ name: "Part" }, meta(ops, "part"))).component!;
    const block = box(ops, 0, 0, 40, 30, 10, "Block");
    must(ops.component.create({ name: "Badge", parent: "root" }, meta(ops, "badge, no body")));
    const logo = must(ops.sketch.create({ plane: { face: { step: block.extrude, role: "top" } } }, meta(ops, "logo sketch"))).feature;
    must(ops.sketch.rectangleTwoPoint({ p0: [5, 5], p1: [15, 15] }, meta(ops, "logo")));
    must(ops.sketch.finish({}, meta(ops, "finish")));
    // Badge has no body: an emboss or hole that names nothing has nothing to work on.
    expect(refused(ops.execute("solid.emboss", { sketch: logo, depth: 2 }, meta(ops, "emboss, no face")), "Disabled").what).toMatch(/no body to emboss/);
    refused(ops.solid.hole({ position: [30, 20, 10], diameter: 6, depth: 5, tip_angle: 180 }, meta(ops, "hole, no targets")), "Disabled");

    must(ops.execute("solid.emboss", { sketch: logo, depth: 2, face: { step: block.extrude, role: "top" } }, meta(ops, "emboss the part's top")));
    expect(body(ops, "Block")!.component).toBe(part);
    expectClose(body(ops, "Block")!.measures.volume_mm3!, 12000 + 200, 1e-6);

    must(ops.solid.hole({ position: [30, 20, 10], diameter: 6, depth: 5, tip_angle: 180, targets: ["Block"] }, meta(ops, "drill the part")));
    expect(body(ops, "Block")!.component).toBe(part);
    expectClose(body(ops, "Block")!.measures.volume_mm3!, 12200 - Math.PI * 9 * 5, 1e-6);
    expect(ops.getState().bodies.map((b) => b.name)).toEqual(["Block"]);
  });

  // Value: protects=an amend moves a cut's `targets` and a fillet's `edges` onto bodies of another component: the cut's
  // 250 mm³ leaves the child's box and comes out of the root's, the fillet's rounding (r 1 on a 10 mm cube: 975.59 mm³ by
  // Steiner's formula) moves from the child's pin to the root's, each body staying in its component, through a cold
  // replay; fails_when=amend's targetsError or filletRefsError gets its step-component check back, or the replay builds
  // the amended step against the old body; why_new=the A2 tests amend only an extrude's distance across components;
  // seam=none; no_claim=an amend of an emboss's face or a combine's tools across components.
  it("amends a cut's targets and a fillet's edges onto bodies of another component", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, 0, 0, 20, 20, 10, "RootBox");
    const rootPin = box(ops, 50, 0, 10, 10, 10, "RootPin");
    const child = must(ops.component.create({ name: "Child" }, meta(ops, "child"))).component!;
    box(ops, 0, 0, 20, 20, 10, "ChildBox");
    const childPin = box(ops, 50, 0, 10, 10, 10, "ChildPin");
    const cutSk = must(ops.sketch.create({ plane: "XY" }, meta(ops, "cut sketch"))).feature;
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [5, 5] }, meta(ops, "notch")));
    must(ops.sketch.finish({}, meta(ops, "finish")));
    const cut = must(ops.solid.extrude({ sketch: cutSk, distance: 10, operation: "cut", targets: ["ChildBox"] }, meta(ops, "notch the child box"))).feature;
    const round = must(ops.solid.fillet({ edges: { all: childPin.extrude }, radius: 1 }, meta(ops, "round the child pin"))).feature;
    const rounded = 512 + 2 * 3 * 64 + Math.PI * 24 + (4 / 3) * Math.PI;
    expectClose(body(ops, "ChildBox")!.measures.volume_mm3!, 4000 - 250, 1e-6);
    expectClose(body(ops, "ChildPin")!.measures.volume_mm3!, rounded, 1e-6);

    must(ops.amend(cut, { targets: ["RootBox"] }, meta(ops, "notch the root box instead")));
    must(ops.amend(round, { edges: { all: rootPin.extrude } }, meta(ops, "round the root pin instead")));
    const check = (o: PilotCadOps) => {
      const at = (name: string) => o.getState().bodies.find((b) => b.name === name)!;
      expectClose(at("ChildBox").measures.volume_mm3!, 4000, 1e-6);
      expectClose(at("RootBox").measures.volume_mm3!, 4000 - 250, 1e-6);
      expectClose(at("ChildPin").measures.volume_mm3!, 1000, 1e-6);
      expectClose(at("RootPin").measures.volume_mm3!, rounded, 1e-6);
      expect(at("RootBox").component).toBeUndefined();
      expect(at("RootPin").component).toBeUndefined();
      expect(at("ChildBox").component).toBe(child);
      expect(o.getState().conflicts).toEqual([]);
    };
    check(ops);
    check(PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry)));
  });

  // Value: protects=a canvas in one component anchors to a sketch of another, and the anchor survives that sketch moving
  // to a third component: the anchor still names the sketch, the image still follows its points (corners at the 40 × 20
  // rectangle), through a cold replay; fails_when=canvas.edit's "sketch in the canvas's component" check or move_features'
  // "would split canvas from its anchor" refusal comes back, or the move drops the anchor; why_new=the C1 canvas test only
  // shows a cross-component frame_sketch refused; seam=none; no_claim=a canvas on a face of another component's body.
  it("anchors a canvas to another component's sketch, and keeps the anchor when the sketch moves", () => {
    const ops = new PilotCadOps(kernel, solver);
    const png1x1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
    const asset = must(ops.addAsset(png1x1)).asset;
    const frame = must(ops.sketch.create({ plane: "XY", name: "Frame" }, meta(ops, "frame sketch"))).feature;
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 20] }, meta(ops, "frame")));
    must(ops.sketch.finish({}, meta(ops, "finish")));
    const view = ops.sketches().find((k) => k.stepId === frame)!;
    const at = (x: number, y: number) => view.points.find((p) => p.id !== "origin" && Math.abs(p.pos[0] - x) < 1e-9 && Math.abs(p.pos[1] - y) < 1e-9)!.id;
    const anchor = { sketch: frame, bottom_left: at(0, 0), bottom_right: at(40, 0), top_left: at(0, 20) };

    const pics = must(ops.component.create({ name: "Pics" }, meta(ops, "pics"))).component!;
    const cv = must(ops.execute("canvas.insert", { path: asset, plane: "XY", width: 10, name: "Blueprint" }, meta(ops, "insert"))).canvas!;
    expect(canvasOf(ops, cv).component).toBe(pics);
    must(ops.execute("canvas.edit", { canvas: cv, anchor }, meta(ops, "anchor to the root's frame")));
    const corners: [number, number, number][] = [[0, 0, 0], [40, 0, 0], [40, 20, 0], [0, 20, 0]];
    const placed = (o: PilotCadOps) => {
      const c = canvasOf(o, cv);
      expect(c.anchor).toEqual(anchor);
      expect(c.anchored).toBe(true);
      c.corners.forEach((k, i) => expectClose(k, corners[i]!, 1e-9));
    };
    placed(ops);

    const other = must(ops.component.create({ name: "Other", parent: "root" }, meta(ops, "other"))).component!;
    must(ops.component.moveFeatures({ features: [frame], component: other }, meta(ops, "move the frame away")));
    expect(ops.sketches().find((k) => k.stepId === frame)!.component).toBe(other);
    expect(canvasOf(ops, cv).component).toBe(pics);
    placed(ops);
    placed(PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry)));
  });

  // Value: protects=an emboss that names its body through a picked face moves, with its sketch, to a third component: the
  // move lands, the body stays in its component with the emboss's 200 mm³ on it, through a cold replay;
  // fails_when=crossComponentMoveError counts a face emboss or engrave as working on an unnamed body again; why_new=the
  // move test below names `targets`, and a face emboss records none; seam=none; no_claim=a face engrave.
  it("moves an emboss that names its face away from that body's component", () => {
    const ops = new PilotCadOps(kernel, solver);
    const part = must(ops.component.create({ name: "Part" }, meta(ops, "part"))).component!;
    const block = box(ops, 0, 0, 40, 30, 10, "Block");
    must(ops.component.create({ name: "Badge", parent: "root" }, meta(ops, "badge")));
    const logo = must(ops.sketch.create({ plane: { face: { step: block.extrude, role: "top" } } }, meta(ops, "logo sketch"))).feature;
    must(ops.sketch.rectangleTwoPoint({ p0: [5, 5], p1: [15, 15] }, meta(ops, "logo")));
    must(ops.sketch.finish({}, meta(ops, "finish")));
    const em = must(ops.execute("solid.emboss", { sketch: logo, depth: 2, face: { step: block.extrude, role: "top" } }, meta(ops, "emboss the part's top"))).feature;
    const other = must(ops.component.create({ name: "Other", parent: "root" }, meta(ops, "other"))).component!;

    const moved = must(ops.component.moveFeatures({ features: [logo, em], component: other }, meta(ops, "move the badge")));
    expect(moved.evaluation.status).toBe("ok");
    const check = (o: PilotCadOps) => {
      const at = o.getState().bodies.find((b) => b.name === "Block")!;
      expect(o.getState().steps.find((s) => s.stepId === em)?.status).toBe("ok");
      expect(at.component).toBe(part);
      expectClose(at.measures.volume_mm3!, 12000 + 200, 1e-6);
    };
    check(ops);
    check(PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry)));
  });

  // Value: protects=a cut that names its target moves to another component than its target body's: the move lands, the
  // cut keeps working on the named body only (not on the root slab it now shares a component with), and a cold replay
  // gives the same volumes (3000 and 4000 mm³); fails_when=crossComponentMoveError refuses explicit targets again, or
  // the replay scopes a moved cut to its new component's bodies; why_new=the C1 move test covers an implicit-target cut,
  // which is still refused; seam=none; no_claim=moving the target body instead of the cut.
  it("moves a cut that names its target away from the target's component", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, 0, 0, 20, 20, 10, "RootSlab");
    const holder = must(ops.component.create({ name: "Holder" }, meta(ops, "holder"))).component!;
    box(ops, 0, 0, 20, 20, 10, "HolderBody");
    const cutSk = must(ops.sketch.create({ plane: "XY" }, meta(ops, "cut sketch"))).feature;
    must(ops.sketch.rectangleTwoPoint({ p0: [5, 5], p1: [15, 15] }, meta(ops, "pocket")));
    must(ops.sketch.finish({}, meta(ops, "finish")));
    const cut = must(ops.solid.extrude({ sketch: cutSk, distance: 10, operation: "cut", targets: ["HolderBody"] }, meta(ops, "pocket the holder"))).feature;

    const moved = must(ops.component.moveFeatures({ features: [cutSk, cut], component: "root" }, meta(ops, "move the cut to the root")));
    expect(moved.evaluation.status).toBe("ok");
    const check = (o: PilotCadOps) => {
      const at = (name: string) => o.getState().bodies.find((b) => b.name === name)!;
      expect(o.getState().steps.find((s) => s.stepId === cut)?.status).toBe("ok");
      expect(at("HolderBody").component).toBe(holder);
      expectClose(at("HolderBody").measures.volume_mm3!, 4000 - 1000, 1e-6);
      expectClose(at("RootSlab").measures.volume_mm3!, 4000, 1e-6);
    };
    check(ops);
    check(PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry)));
  });

  // Value: protects=deleting a parent component whose kept steps lie in its nested child keeps both component.create
  // steps (the child's and the parent's) with the housing's sketch and extrude, deletes both components, and leaves the
  // root bracket as it was, through a cold replay; fails_when=usedFromOutside's walk up the component chain stops at the
  // kept step's own component; why_new=the decision-41 tests delete a component one level deep; seam=none;
  // no_claim=a nested child deleted on its own.
  it("keeps both component.create steps when a kept step lies in a nested child of the deleted component", () => {
    const ops = new PilotCadOps(kernel, solver);
    const outer = must(ops.component.create({ name: "Outer" }, meta(ops, "outer"))).component!;
    const inner = must(ops.component.create({ name: "Inner" }, meta(ops, "inner, under outer"))).component!;
    expect(ops.getState().components!.find((c) => c.id === inner)!.parent).toBe(outer);
    const housing = box(ops, 0, 0, 40, 40, 30, "Housing");
    must(ops.component.activate({ component: "root" }, meta(ops, "root")));
    const sk = must(ops.sketch.create({ plane: { face: { step: housing.extrude, role: "top" } } }, meta(ops, "bracket sketch"))).feature;
    must(ops.sketch.rectangleTwoPoint({ p0: [5, 5], p1: [35, 15] }, meta(ops, "bracket outline")));
    must(ops.sketch.finish({}, meta(ops, "finish")));
    must(ops.solid.extrude({ sketch: sk, distance: 4, name: "Bracket" }, meta(ops, "bracket")));

    const del = must(ops.component.delete({ component: outer }, meta(ops, "delete the outer component")));
    // Both creates, and the housing's sketch (create, rectangle, finish) and extrude.
    expect(del.kept).toEqual(expect.arrayContaining([outer, inner, housing.sketch, housing.extrude]));
    expect(del.kept).toHaveLength(6);
    expect(del.users).toEqual(["root"]);
    for (const o of [ops, PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry))]) {
      expect(o.getState().components).toBeUndefined();
      expect(o.getState().bodies.map((b) => b.name)).toEqual(["Bracket"]);
      expect(o.getState().steps.find((s) => s.stepId === housing.extrude)?.status).toBe("ok");
      expectClose(o.getState().bodies[0]!.measures.bbox.min[2], 30, 1e-6);
      expectClose(o.getState().bodies[0]!.measures.volume_mm3!, 30 * 10 * 4, 1e-6);
    }
  });

  // Value: protects=the delete warning's wording for two users: "<n> steps of the deleted component stay in the history
  // because `<root>`, `<other>` still use them: <labels>", a component.create labelled "component `<name>`", a sketch and
  // an extrude by their feature names, other steps by their command; and `users` naming both components; fails_when=the
  // plural "use" or the user list regresses, or a kept label shows a raw step id; why_new=the decision-41 tests have one
  // user ("still uses them") and match only the head of the sentence; seam=none; no_claim=the one-step wording ("1 step"),
  // or the cut after 20 labels.
  it("names both user components in the delete warning, in the plural", () => {
    const { ops, motor, housing } = motorAndBracket();
    const frame = must(ops.component.create({ name: "Frame", parent: "root" }, meta(ops, "frame"))).component!;
    const sk = must(ops.sketch.create({ plane: { face: { step: housing.extrude, role: "top" } } }, meta(ops, "frame sketch"))).feature;
    must(ops.sketch.rectangleTwoPoint({ p0: [5, 25], p1: [35, 35] }, meta(ops, "rail outline")));
    must(ops.sketch.finish({}, meta(ops, "finish")));
    must(ops.solid.extrude({ sketch: sk, distance: 4, name: "Rail" }, meta(ops, "rail")));
    must(ops.component.activate({ component: "root" }, meta(ops, "root")));

    const del = must(ops.component.delete({ component: motor }, meta(ops, "delete the motor")));
    expect(del.users).toEqual(["root", frame]);
    expect(del.warnings).toContain(
      "5 steps of the deleted component stay in the history because `Untitled`, `Frame` still use them: component `Motor`, Sketch1, sketch.rectangle.two_point, sketch.finish, Extrude1",
    );
    expect(ops.getState().bodies.map((b) => b.name).sort()).toEqual(["Bracket", "Rail"]);
  });

  // Value: protects=an extrude "up to a point" on the top face of another component's body records the face (`to:
  // {face: {step, role: "top"}}`, upstream's To Object pick) rather than the bare point, so the extrude follows that face
  // when its body grows (50 → 60 mm), through a cold replay; fails_when=toAtPoint is scoped to the active component
  // again and records `{point}`, leaving the extrude at 50 mm; why_new=the C1 test only checked that the extrude landed;
  // seam=none; no_claim=a To corner (`vertex`) across components.
  it("records a To point on another component's face as that face, and follows it", () => {
    const ops = new PilotCadOps(kernel, solver);
    const tall = box(ops, 0, 0, 20, 20, 50, "RootTall");
    must(ops.component.create({ name: "Child" }, meta(ops, "child")));
    const sk = must(ops.sketch.create({ plane: "XY" }, meta(ops, "sketch"))).feature;
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [5, 5] }, meta(ops, "rect")));
    must(ops.sketch.finish({}, meta(ops, "finish")));
    const up = must(ops.solid.extrude({ sketch: sk, to: [5, 5, 50], name: "ToPt" }, meta(ops, "up to the root's top"))).feature;
    expect(paramsOf(ops, up)["to"]).toEqual({ face: { step: tall.extrude, role: "top" } });
    expectClose(body(ops, "ToPt")!.measures.volume_mm3!, 5 * 5 * 50, 1e-6);

    must(ops.amend(tall.extrude, { distance: 60 }, meta(ops, "taller")));
    for (const o of [ops, PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry))]) {
      const top = o.getState().bodies.find((b) => b.name === "ToPt")!;
      expectClose(top.measures.bbox.max[2], 60, 1e-6);
      expectClose(top.measures.volume_mm3!, 5 * 5 * 60, 1e-6);
    }
  });

  // Value: protects=a join extrude from a sketch on another component's face while the active component has no solid body
  // joins into that face's body without recording a phantom name or reserving Body1 in namesHeld(), and refuses an
  // explicit name; fails_when=cadops.ts solid.extrude checks only hasSolidBody() in the active component so makes=true
  // records name:"Body1" on a join that made no body; why_new=review finding #1; seam=cadops.ts solid.extrude `makes`;
  // no_claim=a join with all_bodies_touched: true (which ignores faceRule and still makes a new body).
  it("does not reserve a phantom body name when joining onto another component's face from an empty component", () => {
    const ops = new PilotCadOps(kernel, solver);
    const motor = must(ops.component.create({ name: "Motor" }, meta(ops, "motor"))).component!;
    const housing = box(ops, 0, 0, 20, 20, 10, "Housing");
    must(ops.component.activate({ component: "root" }, meta(ops, "back to root")));
    const sk = must(ops.sketch.create({ plane: { face: { step: housing.extrude, role: "top" } } }, meta(ops, "boss sketch"))).feature;
    must(ops.sketch.rectangleTwoPoint({ p0: [2, 2], p1: [8, 8] }, meta(ops, "boss rect")));
    must(ops.sketch.finish({}, meta(ops, "finish")));

    // Explicit name on a face-hosted join is refused, as when the face's body is in the active component.
    refused(ops.solid.extrude({ sketch: sk, distance: 5, operation: "join", name: "Boss" }, meta(ops, "named join")), "BadParams");

    const join = must(ops.solid.extrude({ sketch: sk, distance: 5, operation: "join" }, meta(ops, "join on motor face"))).feature;
    expect(paramsOf(ops, join)["name"]).toBeUndefined();
    expect(ops.getState().bodies.map((b) => [b.name, b.component])).toEqual([["Housing", motor]]);
    expectClose(body(ops, "Housing")!.measures.volume_mm3!, 20 * 20 * 10 + 6 * 6 * 5, 1e-6);

    // Body1 was never made and remains free for a real new body.
    const next = box(ops, 30, 0, 10, 10, 5, "Body1");
    expect(body(ops, "Body1")!.step).toBe(next.extrude);
  });

  // Value: protects=deleting a component keeps an Edit Sketch session (sketch.edit, edits, sketch.finish) appended after
  // an outside step read the sketch, so those steps stay ok and amendable instead of retracted zombies still driving the
  // outside body; fails_when=usedFromOutside's through(id, at) filters sketchSteps by order < at instead of live before
  // the delete; why_new=review finding #2; seam=replay.ts usedFromOutside `through`; no_claim=cancelled Edit Sketch sessions.
  it("keeps later Edit Sketch sessions of a kept sketch when its component is deleted", () => {
    const ops = new PilotCadOps(kernel, solver);
    const motor = must(ops.component.create({ name: "Motor" }, meta(ops, "motor"))).component!;
    const sk = must(ops.sketch.create({ plane: "XY" }, meta(ops, "motor sketch"))).feature;
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 20] }, meta(ops, "first rect")));
    must(ops.sketch.finish({}, meta(ops, "first finish")));
    must(ops.solid.extrude({ sketch: sk, distance: 10, name: "Housing" }, meta(ops, "housing")));

    // Root extrudes Motor's sketch before Edit Sketch reopens it.
    must(ops.component.activate({ component: "root" }, meta(ops, "root")));
    must(ops.solid.extrude({ sketch: sk, distance: 4, name: "Bracket" }, meta(ops, "bracket from motor sketch")));
    expectClose(body(ops, "Bracket")!.measures.volume_mm3!, 20 * 20 * 4, 1e-6);

    // Edit Sketch in Motor adds a second rectangle; producersOf rebuilds Bracket from the later finish.
    must(ops.component.activate({ component: motor }, meta(ops, "motor")));
    const edit = must(ops.sketch.edit({ sketch: sk }, meta(ops, "edit motor sketch"))).feature;
    const rect2 = must(ops.sketch.rectangleTwoPoint({ p0: [30, 0], p1: [40, 10] }, meta(ops, "second rect"))).feature;
    const fin2 = must(ops.sketch.finish({}, meta(ops, "second finish"))).feature;
    expectClose(body(ops, "Bracket")!.measures.volume_mm3!, (20 * 20 + 10 * 10) * 4, 1e-6);

    // Deleting Motor keeps the Edit Sketch session with the sketch, and it remains amendable through history.
    must(ops.component.activate({ component: "root" }, meta(ops, "root")));
    const del = must(ops.component.delete({ component: motor }, meta(ops, "delete motor")));
    expect(del.kept).toEqual(expect.arrayContaining([motor, sk, edit, rect2, fin2]));
    const check = (o: PilotCadOps) => {
      for (const id of [edit, rect2, fin2]) expect(o.getState().steps.find((s) => s.stepId === id)?.status).toBe("ok");
      expectClose(o.getState().bodies.find((b) => b.name === "Bracket")!.measures.volume_mm3!, (20 * 20 + 10 * 10) * 4, 1e-6);
    };
    check(ops);
    check(PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry)));

    must(ops.amend(rect2, { p1: [50, 10] }, meta(ops, "widen second rect through history")));
    expectClose(body(ops, "Bracket")!.measures.volume_mm3!, (20 * 20 + 20 * 10) * 4, 1e-6);
  });

  // Value: protects=an amend of a kept component:"active" extension step that would add a generated step is refused
  // Disabled ("belongs to a deleted component") rather than trying to generate into the deleted component;
  // fails_when=rebuildExtension checks only ownCompStep and skips the guard for active-component extensions;
  // why_new=review finding #3; seam=cadops.ts rebuildExtension deleted-component guard; no_claim=component:"own" owners.
  it("refuses an amend that adds a generated step to a kept component:'active' extension step", () => {
    const ACTIVE_EXT = "test.a2.active/pad";
    if (!REGISTRY.has(ACTIVE_EXT)) {
      registerExtension({
        id: "test.a2.active",
        version: "1.0.0",
        commands: [
          defineCommand({
            id: ACTIVE_EXT,
            effects: "mutating",
            summary: "Active-component test extension",
            component: "active",
            params: object({ name: text(), extra: optional(text()) }),
            result: object({}),
            build: (v) => [
              { local: "sk", command: "sketch.create", params: { plane: "XY" } },
              { local: "rect", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [20, 20] } },
              { local: "fin", command: "sketch.finish", params: {} },
              { local: "body", command: "solid.extrude", params: { distance: 10, name: v.name } },
              ...(v.extra
                ? [
                    { local: "sk2", command: "sketch.create", params: { plane: "XY" } },
                    { local: "rect2", command: "sketch.rectangle.two_point", params: { p0: [30, 0], p1: [40, 10] } },
                    { local: "fin2", command: "sketch.finish", params: {} },
                    { local: "body2", command: "solid.extrude", params: { distance: 5, name: v.extra } },
                  ]
                : []),
            ],
          }),
        ],
      });
    }
    const ops = new PilotCadOps(kernel, solver);
    const holder = must(ops.component.create({ name: "Holder" }, meta(ops, "holder"))).component!;
    const ext = must(ops.execute(ACTIVE_EXT, { name: "Pad" }, meta(ops, "pad")));
    const padBody = ext.generated!["body"]!;
    must(ops.component.activate({ component: "root" }, meta(ops, "root")));
    const sk = must(ops.sketch.create({ plane: { face: { step: padBody, role: "top" } } }, meta(ops, "on pad"))).feature;
    must(ops.sketch.rectangleTwoPoint({ p0: [2, 2], p1: [8, 8] }, meta(ops, "rect")));
    must(ops.sketch.finish({}, meta(ops, "finish")));
    must(ops.solid.extrude({ sketch: sk, distance: 4, name: "Cap" }, meta(ops, "cap")));

    must(ops.component.delete({ component: holder }, meta(ops, "delete holder")));
    const no = refused(ops.amend(ext.feature, { extra: "PadExtra" }, meta(ops, "add second pad")), "Disabled");
    expect(no.what).toMatch(/belongs to a deleted component.*not add sk2/u);
    expect(ops.getState().bodies.map((b) => b.name)).toEqual(["Cap"]);
  });
});
