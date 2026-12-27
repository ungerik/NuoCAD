// Edit Sketch on a finished sketch (upstream sketch.edit): the sketch opens again, its edits land after the step that
// opened it, and the next finish rebuilds the features built on it. Cancel Sketch takes the session back.

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import { expectClose, kernel, meta, must, refused, solver } from "./support.js";

/** A 40 × 30 plate extruded 10 mm, its sketch finished. */
function plate() {
  const ops = new PilotCadOps(kernel, solver);
  const sketch = must(ops.sketch.create({ plane: "XY", name: "PlateSketch" }, meta(ops, "a sketch")));
  must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "the outline")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  must(ops.solid.extrude({ distance: 10, name: "Plate" }, meta(ops, "10 mm")));
  return { ops, sketch: sketch.feature! };
}

const volume = (ops: PilotCadOps) => ops.getState().bodies.find((b) => b.name === "Plate")!.measures.volume_mm3!;

describe("sketch.edit", () => {
  it("opens a finished sketch; the body rebuilds from the edited sketch at the next finish", () => {
    const { ops, sketch } = plate();
    expectClose(volume(ops), 12000, 1e-9);
    must(ops.sketch.edit({ sketch }, meta(ops, "change the plate")));
    expect(ops.getState().activeSketch).toBe(sketch);
    must(ops.sketch.circleCenter({ center: [20, 15], radius: 5 }, meta(ops, "a hole")));
    expectClose(volume(ops), 12000, 1e-9); // still the last build while the sketch is open
    must(ops.sketch.finish({}, meta(ops, "done again")));
    expect(ops.getState().activeSketch).toBeNull();
    expectClose(volume(ops), 12000 - Math.PI * 25 * 10, 1e-6);
  });

  it("rebuilds a fillet on the body too, and takes a sketch by name", () => {
    const { ops } = plate();
    const extrude = ops.getState().steps.find((s) => s.command === "solid.extrude")!.stepId;
    must(ops.solid.fillet({ edges: { all: extrude }, radius: 1 }, meta(ops, "soften it")));
    const before = volume(ops);
    must(ops.sketch.edit({ sketch: "PlateSketch" }, meta(ops, "by name")));
    must(ops.sketch.circleCenter({ center: [20, 15], radius: 5 }, meta(ops, "a hole")));
    must(ops.sketch.finish({}, meta(ops, "done again")));
    const after = volume(ops);
    expect(after).toBeLessThan(before - 700); // the hole went through the filleted body
    expect(ops.getState().steps.filter((s) => s.status !== "ok" && s.status !== "retracted")).toEqual([]);
  });

  it("Cancel Sketch takes the session back, and Undo brings it back", () => {
    const { ops, sketch } = plate();
    must(ops.sketch.edit({ sketch }, meta(ops, "change it")));
    must(ops.sketch.circleCenter({ center: [20, 15], radius: 5 }, meta(ops, "a hole")));
    must(ops.sketch.cancel({}, meta(ops, "never mind")));
    expect(ops.getState().activeSketch).toBeNull();
    expect(ops.sketches().find((k) => k.stepId === sketch)!.curves).toHaveLength(4);
    expectClose(volume(ops), 12000, 1e-9);
    must(ops.edit.undo(meta(ops, "back to editing")));
    expect(ops.getState().activeSketch).toBe(sketch);
    expect(ops.sketches().find((k) => k.stepId === sketch)!.curves).toHaveLength(5);
  });

  it("can open a sketch again after an edit, and refuses while a sketch is open or for an unknown one", () => {
    const { ops, sketch } = plate();
    must(ops.sketch.edit({ sketch }, meta(ops, "first edit")));
    must(ops.sketch.circleCenter({ center: [10, 10], radius: 2 }, meta(ops, "a hole")));
    expect(refused(ops.sketch.edit({ sketch }, meta(ops, "while open")), "Disabled").what).toContain("being edited");
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.sketch.edit({ sketch }, meta(ops, "second edit")));
    must(ops.sketch.circleCenter({ center: [30, 20], radius: 2 }, meta(ops, "another hole")));
    // A finish since this session opened: cancel would not lead back, but the first session's finish is before it.
    must(ops.sketch.cancel({}, meta(ops, "never mind the second")));
    expectClose(volume(ops), 12000 - Math.PI * 4 * 10, 1e-6);
    refused(ops.sketch.edit({ sketch: "NoSuchSketch" }, meta(ops, "unknown")), "BadParams");
    const step = ops.getState().steps.find((s) => s.command === "sketch.edit")!.stepId;
    refused(ops.amend(step, { sketch }, meta(ops, "amend the opening")), "BadParams");
  });

  // Value: protects=Cancel Sketch's promise that the undo history leads back to where Edit Sketch opened the sketch: an
  // extrude built on the sketch is outside it, so amending it during the session blocks the cancel; fails_when=
  // cancelBlocker counts every step naming the sketch (its extrudes too) as the sketch's own, and the cancel takes back
  // the session but leaves the amend; why_new=/code-review found extrudes counted as the sketch's own; seam=none;
  // no_claim=the timeline's delete button.
  it("refuses Cancel after an extrude built on the sketch was amended during the session", () => {
    const { ops, sketch } = plate();
    const extrude = ops.getState().steps.find((s) => s.command === "solid.extrude")!.stepId;
    must(ops.sketch.edit({ sketch }, meta(ops, "change it")));
    must(ops.amend(extrude, { distance: 20 }, meta(ops, "thicker meanwhile")));
    expect(refused(ops.sketch.cancel({}, meta(ops, "cancel now")), "Disabled").what).toContain("outside the sketch changed since Edit Sketch opened it");
    expect(ops.getState().activeSketch).toBe(sketch);
  });

  // Value: protects=Cancel Sketch's promise that the undo history leads back to where Edit Sketch opened the sketch: a
  // sketch step from before the session is outside it, so amending it during the session blocks the cancel; fails_when=
  // cancelBlocker counts every sketch op of the sketch (earlier sessions too) as the session's own, and the cancel
  // retracts only the opener and leaves the amend; why_new=the /ship specialist review reproduced it through the API;
  // seam=none; no_claim=the UI, which never amends a step inside a sketch.
  it("refuses Cancel after a sketch step from before the session was amended during it", () => {
    const { ops, sketch } = plate();
    const rect = ops.getState().steps.find((s) => s.command === "sketch.rectangle.two_point")!.stepId;
    must(ops.sketch.edit({ sketch }, meta(ops, "change it")));
    must(ops.amend(rect, { p0: [0, 0], p1: [50, 30] }, meta(ops, "wider")));
    expect(refused(ops.sketch.cancel({}, meta(ops, "never mind")), "Disabled").what).toContain("outside the sketch changed since Edit Sketch opened it");
    expect(ops.getState().activeSketch).toBe(sketch);
  });

  it("refuses Cancel once the session was finished and opened by undoing that finish", () => {
    const { ops, sketch } = plate();
    must(ops.sketch.edit({ sketch }, meta(ops, "change it")));
    must(ops.sketch.circleCenter({ center: [20, 15], radius: 5 }, meta(ops, "a hole")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.edit.undo(meta(ops, "open again")));
    expect(refused(ops.sketch.cancel({}, meta(ops, "cancel now")), "Disabled").what).toContain("finished since Edit Sketch opened it");
  });
});

describe("sketch.edit retracted", () => {
  // Generated by /ship coverage audit.
  // Value: protects=retracting a finished Edit Sketch step drops that session's edits and the body returns to the
  // pre-edit build; fails_when=sessionRetracted stops skipping steps of a retracted session; why_new=tests cover
  // cancel and undo only, not a timeline retract of the sketch.edit step; seam=none; no_claim=UI timeline wiring
  it("drops the session's edits when the finished sketch.edit step is retracted", () => {
    const { ops, sketch } = plate();
    must(ops.sketch.edit({ sketch }, meta(ops, "change it")));
    must(ops.sketch.circleCenter({ center: [20, 15], radius: 5 }, meta(ops, "a hole")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    expectClose(volume(ops), 12000 - Math.PI * 25 * 10, 1e-6);
    const step = ops.getState().steps.find((s) => s.command === "sketch.edit")!.stepId;
    must(ops.retract(step, meta(ops, "drop the edit")));
    expectClose(volume(ops), 12000, 1e-9);
    expect(ops.sketches().find((k) => k.stepId === sketch)!.curves).toHaveLength(4);
    expect(ops.getState().activeSketch).toBeNull();
  });
});

describe("sketch.edit when the finish before it is taken back", () => {
  // Value: protects=an Edit Sketch step whose sketch is open again at replay (its earlier finish retracted) fails as
  // "open already", and the session's edits land in the reopened sketch so the body still rebuilds; fails_when=replay's
  // closed/finished guard in the sketch.edit case changes or the session's edits are dropped; why_new=no test retracted the
  // finish before an Edit Sketch session; seam=none; no_claim=the UI's timeline Delete wiring.
  it("fails the Edit Sketch step and keeps the session's edits in the reopened sketch", () => {
    const { ops } = plate();
    const sketch = ops.getState().steps.find((s) => s.command === "sketch.create")!.stepId;
    must(ops.sketch.edit({ sketch }, meta(ops, "change it")));
    must(ops.sketch.circleCenter({ center: [20, 15], radius: 5 }, meta(ops, "a hole")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const first = ops.getState().steps.find((s) => s.command === "sketch.finish")!.stepId;
    must(ops.retract(first, meta(ops, "drop the first finish")));
    const edit = ops.getState().steps.find((s) => s.command === "sketch.edit")!;
    expect([edit.status, edit.error]).toEqual(["failed", `sketch ${sketch} is open already`]);
    expect(ops.getState().activeSketch).toBeNull();
    expectClose(volume(ops), 12000 - Math.PI * 25 * 10, 1e-6);
  });
});

describe("sketch.edit of a sketch with a hole", () => {
  // Value: protects=a default extrude of a sketch with a hole keeps its body when Edit Sketch rounds a corner of the
  // outline, its hole still cut; fails_when=the default extrude records its regions by their exact curves again (the
  // extrude fails "no profile is bounded by exactly l1,l2,l3,l4" and the body is gone); why_new=Edit Sketch tests used
  // plates without holes (/ship p1 red team and QA ISSUE-001); seam=none; no_claim=separate loops added later, which the
  // default rule extrudes too.
  it("rebuilds the plate with its hole after a corner of the outline is rounded", () => {
    const ops = new PilotCadOps(kernel, solver);
    const sketch = must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch"))).feature!;
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "the outline")));
    must(ops.sketch.circleCenter({ center: [20, 15], radius: 5 }, meta(ops, "a hole")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 10, name: "Plate" }, meta(ops, "10 mm")));
    must(ops.sketch.edit({ sketch }, meta(ops, "round a corner")));
    must(ops.sketch.fillet({ point: "p3", radius: 4 }, meta(ops, "R4")));
    must(ops.sketch.finish({}, meta(ops, "done again")));
    expect(ops.getState().steps.find((s) => s.command === "solid.extrude")!.status).toBe("ok");
    expectClose(volume(ops), (1200 - (1 - Math.PI / 4) * 16 - Math.PI * 25) * 10, 1e-6);
  });
});

// Upstream 4ad812eac (#17968, ported at 578451de): a second sketch may not take a name another sketch on the path has,
// ASCII case ignored, so a name an extrude or Edit Sketch is given always means one sketch. Checked when the step lands
// (sketch.create and an amend of its name), never on replay: a log written before keeps its duplicates.
describe("sketch names", () => {
  it("refuses a sketch name already in use, ignoring ASCII case, at create and amend", () => {
    const { ops, sketch } = plate();
    const rev = ops.getState().revision;
    const clash = refused(ops.sketch.create({ plane: "XZ", name: "platesketch" }, meta(ops, "the same name, other case")), "BadParams");
    expect(clash.what).toContain(`sketch ${sketch} is called PlateSketch`); // the stored spelling, not the one asked for
    expect(ops.getState().revision).toBe(rev);
    const other = must(ops.sketch.create({ plane: "XZ", name: "Side" }, meta(ops, "another name")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    expect(refused(ops.amend(other.feature!, { name: "PLATESKETCH" }, meta(ops, "rename it onto the first")), "BadParams").what).toContain(`sketch ${sketch} is called PlateSketch`);
    must(ops.amend(other.feature!, { name: "Side" }, meta(ops, "its own name again")));
    must(ops.sketch.edit({ sketch: "PlateSketch" }, meta(ops, "by name: still one sketch")));
  });

  // Value: protects=a name comes free when its sketch leaves the path by undo, Cancel Sketch or a retract (Delete);
  // fails_when=the check matches a retracted sketch.create still in the folded steps (the path filter dropped);
  // why_new=undone steps leave the folded steps, so undo alone passes without the filter; seam=none; no_claim=none.
  it("frees a name when its sketch leaves the path: undo, Cancel Sketch, Delete", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY", name: "Gone" }, meta(ops, "a sketch")));
    must(ops.edit.undo(meta(ops, "not that one")));
    must(ops.sketch.create({ plane: "XY", name: "Gone" }, meta(ops, "the name again")));
    must(ops.sketch.cancel({}, meta(ops, "never mind")));
    must(ops.sketch.create({ plane: "XY", name: "gone" }, meta(ops, "after Cancel Sketch")));
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [10, 10] }, meta(ops, "something in it")));
    const finished = must(ops.sketch.finish({}, meta(ops, "done")));
    expect(finished.feature).toBeTruthy();
    const created = ops.getState().steps.find((s) => s.command === "sketch.create" && s.status !== "retracted")!.stepId;
    must(ops.retract(created, meta(ops, "delete the sketch")));
    must(ops.sketch.create({ plane: "XY", name: "GONE" }, meta(ops, "after Delete")));
  });

  // Value: protects=only a sketch's name is checked against sketch names: a body may share one, as upstream allows a
  // sketch and its extrude to; fails_when=the amend check runs for any step with a name; why_new=no test renames a body
  // onto a sketch's name; seam=none; no_claim=body-name uniqueness (replay.test.ts covers it).
  it("lets a body take a sketch's name", () => {
    const { ops } = plate();
    const extrude = ops.getState().steps.find((s) => s.command === "solid.extrude")!.stepId;
    must(ops.amend(extrude, { name: "platesketch" }, meta(ops, "the body named like its sketch")));
  });

  // Value: protects=a design saved before the check, with two sketches by one name, still opens and replays, and a new
  // sketch by that name is refused; fails_when=the check moves into replay or loading; why_new=the check is new and no test
  // loads such a log; seam=none (PilotCadOps.fromEntries is the loader's own entry); no_claim=which sketch Edit Sketch opens.
  it("opens a log written before the check with two sketches by one name", () => {
    const ops = new PilotCadOps(kernel, solver);
    for (const name of ["Twin", "Other"]) {
      must(ops.sketch.create({ plane: "XY", name }, meta(ops, `sketch ${name}`)));
      must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [10, 10] }, meta(ops, "an outline")));
      must(ops.sketch.finish({}, meta(ops, "done")));
    }
    const entries = ops.entries().map((r) => r.entry.kind === "op" && r.entry.params["name"] === "Other" ? { ...r.entry, params: { ...r.entry.params, name: "twin" } } : r.entry);
    const loaded = PilotCadOps.fromEntries(kernel, solver, entries);
    const sketches = loaded.getState().steps.filter((s) => s.command === "sketch.create");
    expect(sketches.map((s) => s.status)).toEqual(["ok", "ok"]);
    expect(loaded.sketches()).toHaveLength(2);
    refused(loaded.sketch.create({ plane: "YZ", name: "TWIN" }, meta(loaded, "a third twin")), "BadParams");
    // A twin keeps its own name through an amend that sends it back unchanged (as an edit dialog sends every param).
    must(loaded.amend(sketches[1]!.stepId, { plane: "XZ", name: "twin" }, meta(loaded, "move the second twin, same name")));
  });
});

describe("a dimension of a finished sketch", () => {
  /** A rounded 40 × 20 plate, 10 thick, with an edge rounded after it, and the dimension that holds its corners' radius. */
  function plate() {
    const ops = new PilotCadOps(kernel, solver);
    const sketch = must(ops.sketch.create({ plane: "XY", name: "Outline" }, meta(ops, "a sketch"))).feature;
    must(ops.sketch.drawDimensioned({ command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 20] }, dimensions: { width: 40, height: 20 } }, meta(ops, "a plate")));
    const corners = ops.sketches()[0]!.points.filter((p) => p.id !== "origin").map((p) => p.id);
    const made = must(ops.sketch.fillet({ points: corners, radius: 3 }, meta(ops, "rounded corners")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 10 }, meta(ops, "10 thick")));
    const radius = ops.sketches()[0]!.constraints.find((c) => made.created!.dimensions.includes(c.id) && (c.kind as { value?: number }).value === 3)!.id;
    return { ops, sketch, radius };
  }
  const volume = (ops: PilotCadOps) => ops.getState().bodies[0]!.measures.volume_mm3!;
  const rounded = (r: number) => (800 - (4 - Math.PI) * r * r) * 10;

  // Upstream's parameters.change takes a dimension of any sketch, open or not (dim_view.rs change_value).
  it("sketch.toggle_driven with the sketch's name sets its value without opening it, in one undo step", () => {
    const { ops, sketch, radius } = plate();
    expect(volume(ops)).toBeCloseTo(rounded(3), 3);
    const steps = ops.getState().steps.length;
    must(ops.execute("sketch.toggle_driven", { constraint: radius, driven: false, value: 5, sketch: "Outline" }, meta(ops, "rounder corners")));
    expect(ops.getState().activeSketch ?? null).toBeNull();
    expect(volume(ops)).toBeCloseTo(rounded(5), 3);
    must(ops.edit.undo(meta(ops, "back")));
    expect([volume(ops), ops.getState().steps.length]).toEqual([expect.closeTo(rounded(3), 3), steps]);
    must(ops.edit.redo(meta(ops, "again")));
    expect(volume(ops)).toBeCloseTo(rounded(5), 3);
    // The next value amends the step that holds this one.
    const held = ops.foldedSteps().find((s) => s.command === "sketch.toggle_driven")!;
    must(ops.amend(held.stepId, { value: 2 }, meta(ops, "less round")));
    expect(volume(ops)).toBeCloseTo(rounded(2), 3);
    expect(held.params["sketch"]).toBe(sketch);
  });

  it("leaves the design as it was when the sketch cannot take the value", () => {
    const { ops, radius } = plate();
    const [revision, steps] = [ops.revision, ops.getState().steps.length];
    refused(ops.sketch.toggleDriven({ constraint: radius, driven: false, value: -1, sketch: "Outline" }, meta(ops, "no radius")), "BadParams");
    refused(ops.sketch.toggleDriven({ constraint: "k99", driven: false, value: 5, sketch: "Outline" }, meta(ops, "no such dimension")), "BadParams");
    expect([ops.revision, ops.getState().steps.length, ops.getState().activeSketch ?? null]).toEqual([revision, steps, null]);
    // With no sketch named and none open, there is still nothing to edit.
    refused(ops.sketch.toggleDriven({ constraint: radius, driven: false, value: 5 }, meta(ops, "which sketch")), "Disabled");
  });

  it("refuses another sketch while one is open", () => {
    const { ops, radius } = plate();
    must(ops.sketch.create({ plane: "XZ" }, meta(ops, "another")));
    refused(ops.sketch.toggleDriven({ constraint: radius, driven: false, value: 5, sketch: "Outline" }, meta(ops, "the plate's")), "BadParams");
  });
});
