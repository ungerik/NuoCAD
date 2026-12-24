// amend's `current_names`: a step records the bodies it names by the steps that made them, so a name given again keeps its
// body after a rename (owner, 2026-12-10). When another body has taken the name, only the caller knows which is meant: the
// dialogs, which list the names as they are now, say so with `current_names`, and any other caller is warned.

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import { expectClose, kernel, meta, must, refused, solver } from "./support.js";

const CUBE = 1000, HOLE = 40; // a 2 × 2 mm hole through 10 mm
const run = (ops: PilotCadOps, id: string, params: Record<string, unknown>) => must(ops.execute(id, params, meta(ops, id)));
const cube = (ops: PilotCadOps, name: string, x: number) => run(ops, "solid.box", { length: 10, width: 10, height: 10, corner: [x, 0, 0], name }).feature;
const bodies = (ops: PilotCadOps) => Object.fromEntries(ops.getState().bodies.map((b) => [b.name, b.measures]));
const names = (ops: PilotCadOps, step: string) => ops.foldedSteps().find((s) => s.stepId === step)!.bodyNames;
const reopened = (ops: PilotCadOps) => PilotCadOps.fromEntries(kernel, solver, ops.entries().map((r) => r.entry));

/** Cubes A and B with `make`'s step after them; then A is renamed C and B is renamed A. */
function swapped(make: (ops: PilotCadOps) => string) {
  const ops = new PilotCadOps(kernel, solver);
  const a = cube(ops, "A", 0), b = cube(ops, "B", 30);
  const step = make(ops);
  must(ops.amend(a, { name: "C" }, meta(ops, "A is C")));
  must(ops.amend(b, { name: "A" }, meta(ops, "B is A")));
  return { ops, step };
}

/** A cut through both cubes along X, given one of them. */
const CUTS: Record<string, (ops: PilotCadOps) => string> = {
  "solid.box": (ops) => run(ops, "solid.box", { length: 60, width: 2, height: 2, corner: [-5, 4, 4], operation: "cut", targets: ["A"] }).feature,
  "solid.extrude": (ops) => {
    must(ops.sketch.create({ plane: "YZ" }, meta(ops, "a sketch")));
    must(ops.sketch.rectangleTwoPoint({ p0: [4, 4], p1: [6, 6] }, meta(ops, "the hole")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    return must(ops.solid.extrude({ distance: 60, operation: "cut", targets: ["A"] } as never, meta(ops, "the cut"))).feature;
  },
};

describe("an amend that gives a body name another body has taken", () => {
  // The mark a name gets when its body is gone (" (missing)") is also a name a body can have.
  it("keeps the tool of a combine whose own name ends in (missing)", () => {
    const ops = new PilotCadOps(kernel, solver);
    cube(ops, "A", 0);
    const tool = cube(ops, "B", 5), other = cube(ops, "C", 40);
    const step = run(ops, "solid.combine", { operation: "join", target: "A", tools: ["B"] }).feature;
    must(ops.amend(tool, { name: "B (missing)" }, meta(ops, "the tool's new name")));
    must(ops.amend(other, { name: "B" }, meta(ops, "C is B")));
    must(ops.amend(step, { target: "B" }, meta(ops, "another target"), { current_names: true }));
    expect(names(ops, step)).toEqual({ target: "B", tools: ["B (missing)"] });
  });

  it.each(Object.keys(CUTS))("%s: keeps the body it recorded and says so, and takes the other with current_names", (id) => {
    const { ops, step } = swapped(CUTS[id]!);
    expectClose(bodies(ops)["C"]!.volume_mm3, CUBE - HOLE, 1e-9);
    const kept = must(ops.amend(step, { targets: ["A"] }, meta(ops, "the same target")));
    expect(kept.warnings).toEqual([expect.stringMatching(/^\/params\/targets: A is the body step .* recorded, now called C; another body has the name A now/)]);
    expectClose(bodies(ops)["C"]!.volume_mm3, CUBE - HOLE, 1e-9);
    expect(names(ops, step)).toEqual({ targets: ["C"] });
    // As the dialog sends it unchanged: C is the body it cuts, so nothing moves.
    const same = must(ops.amend(step, { targets: ["C"] }, meta(ops, "unchanged"), { current_names: true }));
    expect(same.warnings).toEqual([]);
    expectClose(bodies(ops)["C"]!.volume_mm3, CUBE - HOLE, 1e-9);
    const taken = must(ops.amend(step, { targets: ["A"] }, meta(ops, "the other cube"), { current_names: true }));
    expect(taken.warnings).toEqual([]);
    for (const o of [ops, reopened(ops)]) {
      expectClose(bodies(o)["C"]!.volume_mm3, CUBE, 1e-9);
      expectClose(bodies(o)["A"]!.volume_mm3, CUBE - HOLE, 1e-9);
      expect(names(o, step)).toEqual({ targets: ["A"] });
    }
    must(ops.amend(step, { targets: ["C", "A"] }, meta(ops, "both"), { current_names: true }));
    expectClose(bodies(ops)["C"]!.volume_mm3, CUBE - HOLE, 1e-9);
    expectClose(bodies(ops)["A"]!.volume_mm3, CUBE - HOLE, 1e-9);
  });

  it("takes the body picked when the same call defines a parameter, as its preview shows", () => {
    const { ops, step } = swapped(CUTS["solid.box"]!);
    const edit = { targets: ["A"], height: "h = 3" };
    const shown = must(ops.preview((m) => ops.amend(step, edit, m, { current_names: true })));
    expect(shown.bodies.map((b) => b.name).sort()).toEqual(["A", "C"]);
    expect([...shown.result.changed_bodies].sort()).toEqual(["A", "C"]);
    expect(must(ops.amend(step, edit, meta(ops, "the other cube, taller"), { current_names: true })).defined).toEqual(["h"]);
    expectClose(bodies(ops)["C"]!.volume_mm3, CUBE, 1e-9);
    expectClose(bodies(ops)["A"]!.volume_mm3, CUBE - 60, 1e-9);
    // Refused after the parameter landed: the parameter goes with it, and the names are the recorded ones again.
    const before = ops.getState().steps.length;
    expect(refused(ops.amend(step, { targets: ["None"], height: "k = 4" }, meta(ops, "no such body"), { current_names: true }), "BadParams").what).toMatch(/target/i);
    expect(ops.getState().steps).toHaveLength(before);
    expect(names(ops, step)).toEqual({ targets: ["A"] });
  });

  it("a requirement measures the body picked, and says when it keeps the one it recorded", () => {
    const { ops, step } = swapped((o) => {
      cube(o, "D", 60);
      return must(o.requirement.clearance({ prose: "the cubes keep apart", a: "A", b: "D", min_mm: 5 }, meta(o, "a gap"))).feature;
    });
    const a = () => (must(ops.requirement.list({})) as { requirements: { step: string; a: { body: string | null } | null }[] }).requirements.find((r) => r.step === step)!.a!.body;
    expect(a()).toBe("C");
    expect(must(ops.amend(step, { a: "A" }, meta(ops, "as recorded"))).warnings).toEqual([expect.stringContaining("now called C")]);
    expect(a()).toBe("C");
    // Another body loosens the requirement, which wants a reason (its history keeps it).
    expect(refused(ops.amend(step, { a: "A" }, meta(ops, "the other cube"), { current_names: true }), "BadParams").what).toMatch(/other bodies/);
    must(ops.amend(step, { a: "A", weaken: { reason: "the other cube is the one that moves" } }, meta(ops, "the other cube"), { current_names: true }));
    expect(a()).toBe("A");
  });

  // A shell without faces to open names the body it hollows, by the step that made it, as the others do.
  it("solid.shell hollows the body picked", () => {
    const { ops, step } = swapped((o) => run(o, "solid.shell", { body: "A", thickness: 1 }).feature);
    const HOLLOW = CUBE - 8 ** 3;
    expectClose(bodies(ops)["C"]!.volume_mm3, HOLLOW, 1e-6);
    const kept = must(ops.amend(step, { body: "A" }, meta(ops, "the same body")));
    expect(kept.warnings).toEqual([expect.stringContaining("now called C")]);
    expect(names(ops, step)).toEqual({ target: "C" });
    expectClose(bodies(ops)["A"]!.volume_mm3, CUBE, 1e-6);
    must(ops.amend(step, { body: "A" }, meta(ops, "the other cube"), { current_names: true }));
    for (const o of [ops, reopened(ops)]) {
      expectClose(bodies(o)["C"]!.volume_mm3, CUBE, 1e-6);
      expectClose(bodies(o)["A"]!.volume_mm3, HOLLOW, 1e-6);
      expect(names(o, step)).toEqual({ target: "A" });
    }
  });

  it("solid.move and solid.remove take the body picked", () => {
    const moved = swapped((ops) => run(ops, "solid.move", { bodies: ["A"], translate: [0, 100, 0] }).feature);
    must(moved.ops.amend(moved.step, { bodies: ["A"] }, meta(moved.ops, "the other cube"), { current_names: true }));
    expectClose(bodies(moved.ops)["C"]!.bbox.min, [0, 0, 0], 1e-6);
    expectClose(bodies(moved.ops)["A"]!.bbox.min, [30, 100, 0], 1e-6);
    const removed = swapped((ops) => run(ops, "solid.remove", { bodies: ["A"] }).feature);
    expect(Object.keys(bodies(removed.ops))).toEqual(["A"]);
    must(removed.ops.amend(removed.step, { bodies: ["A"] }, meta(removed.ops, "the other cube"), { current_names: true }));
    expect(Object.keys(bodies(removed.ops))).toEqual(["C"]);
  });

  it("surface.thicken takes the surface picked of two that one step moved", () => {
    const ops = new PilotCadOps(kernel, solver);
    for (const [name, x] of [["A", 0], ["B", 100]] as const) {
      must(ops.sketch.create({ plane: "XY" }, meta(ops, name)));
      must(ops.sketch.line({ points: [[x, 0], [x + 10, 0]] }, meta(ops, "a line")));
      must(ops.sketch.finish({}, meta(ops, "done")));
      run(ops, "surface.extrude", { curves: ["l1"], distance: 10, name });
    }
    run(ops, "solid.move", { bodies: ["A", "B"], translate: [0, 5, 0] });
    const step = run(ops, "surface.thicken", { bodies: ["B"], thickness: 1, name: "Plate" }).feature;
    expect(names(ops, step)).toEqual({ bodies: ["B"] });
    expectClose(bodies(ops)["Plate"]!.bbox.min[0], 100, 1e-6);
    must(ops.amend(step, { bodies: ["A"] }, meta(ops, "the other sheet"), { current_names: true }));
    expect(names(ops, step)).toEqual({ bodies: ["A"] });
    expectClose(bodies(ops)["Plate"]!.bbox.min[0], 0, 1e-6);
  });

  it("says that it keeps the body recorded, also when a later step used up the other one of that name", () => {
    const { ops, step } = swapped(CUTS["solid.box"]!);
    run(ops, "solid.remove", { bodies: ["A"] });
    expect(must(ops.amend(step, { targets: ["A"] }, meta(ops, "the same target"))).warnings).toEqual([expect.stringContaining("now called C")]);
    expectClose(bodies(ops)["C"]!.volume_mm3, CUBE - HOLE, 1e-9);
  });

  it("shows a body once that an edit named by its old and its new name, so a dialog's edit is taken", () => {
    const ops = new PilotCadOps(kernel, solver);
    const a = cube(ops, "A", 0);
    const step = CUTS["solid.box"]!(ops);
    must(ops.amend(a, { name: "C" }, meta(ops, "A is C")));
    must(ops.amend(step, { targets: ["A", "C"] }, meta(ops, "both names")));
    expect(names(ops, step)).toEqual({ targets: ["C"] });
    must(ops.amend(step, { targets: ["C"], height: 4 }, meta(ops, "a higher slot"), { current_names: true }));
    expectClose(bodies(ops)["C"]!.volume_mm3, CUBE - 2 * HOLE, 1e-9);
  });

  it("solid.combine takes the target and the tools picked", () => {
    const { ops, step } = swapped((o) => {
      run(o, "solid.box", { length: 60, width: 2, height: 2, corner: [-5, 4, 4], name: "Bar" });
      return must(o.solid.combine({ target: "A", tools: ["Bar"], operation: "cut", keep_tools: true }, meta(o, "the slot"))).feature;
    });
    expectClose(bodies(ops)["C"]!.volume_mm3, CUBE - 40, 1e-9);
    must(ops.amend(step, { target: "A" }, meta(ops, "the other cube"), { current_names: true }));
    expectClose(bodies(ops)["C"]!.volume_mm3, CUBE, 1e-9);
    expectClose(bodies(ops)["A"]!.volume_mm3, CUBE - 40, 1e-9);
    // The bar cut by the cube called C, then by the one called A.
    must(ops.amend(step, { target: "Bar", tools: ["C"] }, meta(ops, "the bar"), { current_names: true }));
    expectClose(bodies(ops)["Bar"]!.volume_mm3, 200, 1e-9);
    expect(refused(ops.amend(step, { target: "A", tools: ["A"] }, meta(ops, "itself"), { current_names: true }), "BadParams").what).toMatch(/own tool/);
  });

  it("records the step's other bodies under their current names too, so a later edit reads the step the same way", () => {
    // The bodies meet, so the cube recorded as A (called C now) can be cut by the one called A now.
    const ops = new PilotCadOps(kernel, solver);
    const a = cube(ops, "A", 0), b = cube(ops, "B", 5);
    cube(ops, "D", 8);
    const step = must(ops.solid.combine({ target: "A", tools: ["D"], operation: "cut", keep_tools: true }, meta(ops, "the notch"))).feature;
    must(ops.amend(a, { name: "C" }, meta(ops, "A is C")));
    must(ops.amend(b, { name: "A" }, meta(ops, "B is A")));
    must(ops.amend(step, { tools: ["A"] }, meta(ops, "another tool"), { current_names: true }));
    expect(ops.foldedSteps().find((s) => s.stepId === step)!.params).toMatchObject({ target: "C", tools: ["A"] });
    expectClose(bodies(ops)["C"]!.volume_mm3, CUBE / 2, 1e-9);
    must(ops.amend(step, { keep_tools: false }, meta(ops, "the tool goes")));
    expect(Object.keys(bodies(ops)).sort()).toEqual(["C", "D"]);
    expectClose(bodies(reopened(ops))["C"]!.volume_mm3, CUBE / 2, 1e-9);
  });

  it("takes the body that has the name of a deleted one", () => {
    const ops = new PilotCadOps(kernel, solver);
    const a = cube(ops, "A", 0), b = cube(ops, "B", 30);
    const step = CUTS["solid.box"]!(ops);
    must(ops.retract(a, meta(ops, "A goes")));
    must(ops.amend(b, { name: "A" }, meta(ops, "B is A")));
    expectClose(bodies(ops)["A"]!.volume_mm3, CUBE, 1e-9);
    must(ops.amend(step, { targets: ["A"] }, meta(ops, "the one there is"), { current_names: true }));
    expectClose(bodies(ops)["A"]!.volume_mm3, CUBE - HOLE, 1e-9);
    expect(names(ops, step)).toEqual({ targets: ["A"] });
  });

  it("takes the body that has the name of a deleted one, though a later step used it up", () => {
    const ops = new PilotCadOps(kernel, solver);
    const a = cube(ops, "A", 0), b = cube(ops, "B", 30);
    cube(ops, "D", 35);
    const step = CUTS["solid.box"]!(ops);
    must(ops.retract(a, meta(ops, "A goes")));
    must(ops.amend(b, { name: "A" }, meta(ops, "B is A")));
    must(ops.solid.combine({ target: "D", tools: ["A"], operation: "join" }, meta(ops, "A is used up")));
    expect(names(ops, step)).toEqual({ targets: ["A (missing)"] });
    must(ops.amend(step, { targets: ["A"] }, meta(ops, "the one there is"), { current_names: true }));
    // The slot runs through the first half of what is one bar now: 5 mm of it are only the cube cut.
    expectClose(bodies(ops)["D"]!.volume_mm3, 1500 - 5 * 4, 1e-9);
  });

  it("Paste New gives no body of the copy the name of one a step used up, so the name still means one body", () => {
    const ops = new PilotCadOps(kernel, solver);
    const part = run(ops, "component.create", { name: "Part" }).component!;
    cube(ops, "A", 0), cube(ops, "B", 5);
    const step = must(ops.solid.combine({ target: "A", tools: ["B"], operation: "cut" }, meta(ops, "the notch"))).feature;
    run(ops, "component.activate", { component: "root" });
    run(ops, "component.paste_new", { component: part });
    const copied = ops.foldedSteps().filter((s) => s.command === "solid.combine").find((s) => s.stepId !== step)!;
    expect(copied.bodyNames).toEqual({ target: "A (2)", tools: ["B (2)"] });
    // Both tools can stand beside their targets again.
    must(ops.amend(copied.stepId, { keep_tools: true }, meta(ops, "the copy keeps its tool")));
    must(ops.amend(step, { tools: ["B"], keep_tools: true }, meta(ops, "so does the first"), { current_names: true }));
    for (const o of [ops, reopened(ops)]) {
      expect(Object.fromEntries(Object.entries(bodies(o)).map(([n, m]) => [n, Math.round(m.volume_mm3!)]))).toEqual({ A: CUBE / 2, B: CUBE, "A (2)": CUBE / 2, "B (2)": CUBE });
    }
  });

  it("gives the copy of a used-up body named by a space a name of its own", () => {
    const ops = new PilotCadOps(kernel, solver);
    const part = run(ops, "component.create", { name: "Part" }).component!;
    cube(ops, "A", 0), cube(ops, " ", 5);
    const step = must(ops.solid.combine({ target: "A", tools: [" "], operation: "cut" }, meta(ops, "the notch"))).feature;
    run(ops, "component.activate", { component: "root" });
    run(ops, "component.paste_new", { component: part });
    must(ops.amend(step, { keep_tools: true }, meta(ops, "the first keeps its tool")));
    expect(bodies(ops)["A (2)"]!.volume_mm3).toBeCloseTo(CUBE / 2, 6);
    expect(ops.getState().steps.filter((s) => s.status === "failed")).toEqual([]);
  });

  it("mirrors every body of two whose long names differ by a space before and the end cut off", () => {
    const ops = new PilotCadOps(kernel, solver);
    run(ops, "component.create", { name: "Part" });
    const names = ["x".repeat(190), ` ${"x".repeat(190)}yz`, "C"];
    names.forEach((n, k) => cube(ops, n, 20 * k));
    run(ops, "component.activate", { component: "root" });
    must(ops.component.mirror({ components: ["Part:1"], plane: "YZ", as: "opposite_hand" }, meta(ops, "the other hand")));
    expect(Object.keys(bodies(ops))).toHaveLength(6);
    expect(ops.getState().steps.filter((s) => s.status === "failed")).toEqual([]);
  });

  it("cuts a long body name short for its mirror image, so that the design holds it", () => {
    const ops = new PilotCadOps(kernel, solver);
    run(ops, "component.create", { name: "Part" });
    const long = "x".repeat(200);
    cube(ops, long, 5);
    run(ops, "component.activate", { component: "root" });
    for (let k = 0; k < 2; k++) must(ops.component.mirror({ components: ["Part:1"], plane: "YZ", as: "opposite_hand" }, meta(ops, "the other hand")));
    expect(Object.keys(bodies(ops)).sort()).toEqual([`${"x".repeat(189)} (mirror 2)`, `${"x".repeat(191)} (mirror)`, long].sort());
  });

  it("keeps the name of a mirrored component's body that a step used up, in a copy, a new body and a second mirror", () => {
    const ops = new PilotCadOps(kernel, solver);
    const part = run(ops, "component.create", { name: "Part" }).component!;
    cube(ops, "B", 5);
    run(ops, "component.activate", { component: "root" });
    const mirror = () => must(ops.component.mirror({ components: ["Part:1"], plane: "YZ", as: "opposite_hand" }, meta(ops, "the other hand"))).placements![0]!.component;
    const hand = mirror();
    run(ops, "component.activate", { component: hand });
    cube(ops, "A", -20);
    const step = must(ops.solid.combine({ target: "A", tools: ["B (mirror)"], operation: "cut" }, meta(ops, "the notch"))).feature;
    run(ops, "component.activate", { component: "root" });
    run(ops, "component.paste_new", { component: hand });
    const copied = ops.foldedSteps().filter((s) => s.command === "solid.combine").find((s) => s.stepId !== step)!;
    expect(copied.bodyNames).toEqual({ target: "A (2)", tools: ["B (mirror) (2)"] });
    expect(refused(ops.execute("solid.sphere", { radius: 1, name: "B (mirror)" }, meta(ops, "a ball")), "BadParams").what).toMatch(/no other body uses/);
    mirror();
    expect(Object.keys(bodies(ops))).toContain("B (mirror 2)");
    // Every tool can stand beside its target again.
    for (const s of [copied.stepId, step]) must(ops.amend(s, { keep_tools: true }, meta(ops, "keep the tool")));
    for (const o of [ops, reopened(ops)]) {
      expect(Object.keys(bodies(o)).sort()).toEqual(["A", "A (2)", "B", "B (mirror 2)", "B (mirror)", "B (mirror) (2)"]);
      expect(o.getState().steps.filter((s) => s.status !== "ok" && s.status !== "retracted")).toEqual([]);
    }
    expect(part).not.toBe(hand);
  });

  it("keeps the name a body was given by the design, and no step names, when a later step uses it up", () => {
    const ops = new PilotCadOps(kernel, solver);
    const a = cube(ops, "A", 0);
    // The join made no body of its own while A stood, so it names none.
    const joined = run(ops, "solid.box", { length: 10, width: 10, height: 10, corner: [5, 0, 0], operation: "join", targets: ["A"] }).feature;
    must(ops.retract(a, meta(ops, "A goes")));
    must(ops.amend(joined, { targets: null }, meta(ops, "with whatever there is")));
    const [name] = Object.keys(bodies(ops)) as [string];
    const b = cube(ops, "B", 30);
    const cut = run(ops, "solid.box", { length: 60, width: 2, height: 2, corner: [-5, 4, 4], operation: "cut", targets: [name] }).feature;
    const gone = run(ops, "solid.remove", { bodies: [name] }).feature;
    expect(refused(ops.amend(b, { name }, meta(ops, "B takes its name")), "BadParams").what).toMatch(/no other body uses/);
    must(ops.amend(cut, { targets: [name], height: 4 }, meta(ops, "the same body"), { current_names: true }));
    must(ops.retract(gone, meta(ops, "it is back")));
    expectClose(bodies(ops)[name]!.volume_mm3, CUBE - 2 * HOLE, 1e-9);
    expectClose(bodies(ops)["B"]!.volume_mm3, CUBE, 1e-9);
  });

  it("a requirement takes the body that has the name of one deleted with its component", () => {
    const ops = new PilotCadOps(kernel, solver);
    cube(ops, "D", 60);
    const part = run(ops, "component.create", { name: "Part" }).component!;
    cube(ops, "A", 0);
    run(ops, "component.activate", { component: "root" });
    const step = must(ops.requirement.clearance({ prose: "the cubes keep apart", a: "A", b: "D", min_mm: 5 }, meta(ops, "a gap"))).feature;
    const met = () => (must(ops.requirement.list({})) as { requirements: { step: string; status: string; a: { body: string | null } | null }[] }).requirements.find((r) => r.step === step)!;
    run(ops, "component.delete", { component: part });
    cube(ops, "A", 30);
    must(ops.amend(step, { a: "A", weaken: { reason: "the part was made again" } }, meta(ops, "the new cube"), { current_names: true }));
    expect(met().a!.body).toBe("A");
    expect(met().status).toBe("pass");
  });

  it("takes the body that has the name of one its step makes no more", () => {
    const ops = new PilotCadOps(kernel, solver);
    const b = cube(ops, "B", 30);
    const a = cube(ops, "A", 0);
    const step = CUTS["solid.box"]!(ops);
    // A's step cuts B now and makes no body.
    must(ops.amend(a, { operation: "cut", targets: ["B"], corner: [35, 0, 0] }, meta(ops, "A cuts B")));
    must(ops.amend(b, { name: "A" }, meta(ops, "B is A")));
    expect(names(ops, step)).toEqual({ targets: ["A (missing)"] });
    must(ops.amend(step, { targets: ["A"] }, meta(ops, "the one there is"), { current_names: true }));
    expectClose(bodies(ops)["A"]!.volume_mm3, (CUBE - HOLE) / 2, 1e-9);
  });

  it("refuses a body made after the step, and leaves the design as it was", () => {
    const { ops, step } = swapped(CUTS["solid.box"]!);
    cube(ops, "Late", 60);
    const before = bodies(ops);
    expect(refused(ops.amend(step, { targets: ["Late"] }, meta(ops, "too late"), { current_names: true }), "BadParams").what).toMatch(/before/);
    expect(bodies(ops)).toEqual(before);
    // The refused call left the step's recorded names in place: without the flag, A still means the first cube.
    must(ops.amend(step, { targets: ["A"] }, meta(ops, "as recorded")));
    expectClose(bodies(ops)["C"]!.volume_mm3, CUBE - HOLE, 1e-9);
  });
});
