// The history marker (src/ops/marker.ts): rolling the history back, what goes in meanwhile, and rolling it forward again
// (docs/plans/2027-01-01-agent-command-interfaces.md, "Rolling the history back in the app").

import { describe, expect, it } from "vitest";
import { DesignOps, type OpResult } from "../src/ops/cadops.js";
import { box, expectClose, kernel, meta, must, refused, reopened, solver } from "./support.js";

type Reply = OpResult & Record<string, any>;
const run = (ops: DesignOps, command: string, params: Record<string, unknown> = {}) => must(ops.execute(command, params, meta(ops, command))) as Reply;
const no = (ops: DesignOps, command: string, params: Record<string, unknown>, code = "BadParams") => refused(ops.execute(command, params, meta(ops, command)), code as never);
const read = (ops: DesignOps, command: string, params: Record<string, unknown> = {}) => must(ops.read(command, params)) as any;
const volume = (ops: DesignOps, name = "Box") => ops.getState().bodies.find((b) => b.name === name)?.measures.volume_mm3 ?? null;
const undo = (ops: DesignOps) => must(ops.undo(meta(ops, "undo")));
const redo = (ops: DesignOps) => must(ops.redo(meta(ops, "redo")));
const at = (ops: DesignOps) => ops.getState().rolledBack?.position ?? null;
const names = (ops: DesignOps) => read(ops, "document.inspect", { timeline: "summary" }).timeline.map((t: any) => t.id) as string[];

const HOLE = Math.PI * 9 * 20, ROUND = (9 - (Math.PI * 9) / 4) * 20;
/** A 40 × 30 × 20 box, a hole of 6 mm through it and a fillet of a corner edge. */
function plate() {
  const ops = new DesignOps(kernel, solver);
  const base = box(ops).extrude.feature!;
  const sketch = ops.foldedSteps().find((s) => s.command === "sketch.create")!.stepId;
  const hole = run(ops, "solid.hole", { position: [10, 10, 20], direction: [0, 0, -1], diameter: 6 }).feature;
  const fillet = run(ops, "solid.fillet", { edges: [{ step: base, role: "side:l1|side:l2" }], radius: 3 }).feature;
  return { ops, sketch, base, hole, fillet };
}
const hole2 = { position: [30, 20, 20], direction: [0, 0, -1], diameter: 6 };

describe("the history marker", () => {
  it("shows the design as it was at a feature, and goes back and forward step by step", () => {
    const { ops, base } = plate(), entries = JSON.stringify(ops.entries()), revision = ops.revision;
    expect(at(ops)).toBeNull();
    expect(run(ops, "timeline.step_back")).toMatchObject({ position: 3, feature_count: 4, at_end: false, marker_moved: true });
    expectClose(volume(ops), 24000 - HOLE);
    expect(run(ops, "timeline.rollback", { feature: base })).toMatchObject({ position: 2 });
    expectClose(volume(ops), 24000);
    expect(run(ops, "timeline.roll_to_start")).toMatchObject({ position: 0 });
    expect(ops.getState().bodies).toEqual([]);
    expect(run(ops, "timeline.step_back")).toMatchObject({ position: 0, marker_moved: false });
    expect(run(ops, "timeline.step_forward")).toMatchObject({ position: 1 });
    expect(run(ops, "timeline.rollback", { position: 3 })).toMatchObject({ position: 3, rolled_back: { position: 3, feature_count: 4, note: expect.stringContaining("timeline.roll_to_end") } });
    expect(run(ops, "timeline.rollback", { position: "end" }).rolled_back).toBeUndefined();
    expectClose(volume(ops), 24000 - HOLE - ROUND);
    // None of it is in the log.
    expect(JSON.stringify(ops.entries())).toBe(entries);
    expect(ops.revision).toBe(revision);
    no(ops, "timeline.rollback", {});
    no(ops, "timeline.rollback", { position: 1, feature: base });
    no(ops, "timeline.rollback", { position: -1 });
    no(ops, "timeline.rollback", { feature: "nothing" });
  });

  it("puts new features in at the marker, which stays behind them, and keeps the file complete", () => {
    const { ops, sketch, base, hole, fillet } = plate();
    run(ops, "timeline.rollback", { feature: base });
    const a = run(ops, "solid.hole", hole2);
    expect(a.rolled_back).toMatchObject({ position: 3, feature_count: 5, after: { feature: a.feature }, before: { feature: hole } });
    const b = run(ops, "solid.fillet", { edges: [{ step: base, role: "side:l3|side:l4" }], radius: 3 }).feature;
    expectClose(volume(ops), 24000 - HOLE - ROUND);
    expect(names(ops)).toEqual([sketch, base, a.feature, b, hole, fillet]);
    // A file written now opens with all of it.
    const file = reopened(ops);
    expect(at(file)).toBeNull();
    expect(names(file)).toEqual([sketch, base, a.feature, b, hole, fillet]);
    expectClose(volume(file), 24000 - 2 * HOLE - 2 * ROUND);
    expect(run(ops, "timeline.roll_to_end")).toMatchObject({ failing: [], at_end: true });
    expectClose(volume(ops), 24000 - 2 * HOLE - 2 * ROUND);
    // Behind the end, a step goes to the end again.
    expect((ops.entries().at(-1)!.entry as { before?: string }).before).toBe(hole);
    run(ops, "solid.hole", { ...hole2, position: [20, 15, 20] });
    expect((ops.entries().at(-1)!.entry as { before?: string }).before).toBeUndefined();
  });

  it("names the features that fail by what went in before them, and keeps them", () => {
    const { ops, base, fillet } = plate();
    run(ops, "timeline.rollback", { feature: base });
    // The edge the fillet rounds is gone by then.
    run(ops, "solid.chamfer", { edges: [{ step: base, role: "side:l1|side:l2" }], distance: 5 });
    const r = run(ops, "timeline.roll_to_end");
    expect(r.failing).toMatchObject([{ feature: fillet, error: expect.any(String) }]);
    expect(names(ops)).toHaveLength(5);
  });

  it("undoes moves of the marker and changes in the order they were made", () => {
    const { ops, base } = plate();
    run(ops, "timeline.rollback", { feature: base });
    run(ops, "solid.hole", hole2);
    run(ops, "timeline.roll_to_end");
    expect(ops.nextUndoRedo().undo).toMatchObject({ command: "timeline.roll_to_end" });
    undo(ops);
    expect(at(ops)).toBe(3);
    undo(ops);
    expect(at(ops)).toBe(2);
    expectClose(volume(ops), 24000);
    undo(ops);
    expect(at(ops)).toBeNull();
    expectClose(volume(ops), 24000 - HOLE - ROUND);
    for (let i = 0; i < 3; i++) redo(ops);
    expect(at(ops)).toBeNull();
    expectClose(volume(ops), 24000 - 2 * HOLE - ROUND);
    refused(ops.redo(meta(ops, "nothing left")), "Disabled");
  });

  it("edits what is in front of the marker and refuses what is behind it", () => {
    const { ops, hole, fillet } = plate();
    run(ops, "timeline.step_back");
    must(ops.amend(hole, { diameter: 10 }, meta(ops, "wider")));
    expectClose(volume(ops), 24000 - Math.PI * 25 * 20);
    expect(refused(ops.amend(fillet, { radius: 2 }, meta(ops, "behind")), "BadParams").what).toContain("timeline.rollback");
    run(ops, "timeline.roll_to_end");
    expectClose(volume(ops), 24000 - Math.PI * 25 * 20 - ROUND);
  });

  it("deletes, suppresses and reorders on the complete design, and keeps the marker among what is left", () => {
    const { ops, sketch, base, hole, fillet } = plate();
    run(ops, "timeline.rollback", { feature: base });
    // What would break behind the marker is found.
    expect(no(ops, "timeline.delete", { features: [base] }).what).toContain("would fail");
    expect(at(ops)).toBe(2);
    run(ops, "timeline.suppress", { features: [fillet] });
    expect(at(ops)).toBe(2);
    expect(read(ops, "document.inspect").timeline.map((t: any) => [t.status, t.suppressed ?? false])).toEqual([["ok", false], ["ok", false], ["rolled_back", false], ["rolled_back", true]]);
    run(ops, "timeline.suppress", { features: [fillet], suppressed: false });
    // Deleting the feature the marker stands before leaves it before the next one.
    run(ops, "timeline.delete", { features: [hole] });
    expect(ops.getState().rolledBack).toMatchObject({ position: 2, feature_count: 3, before: { feature: fillet } });
    const a = run(ops, "solid.hole", hole2).feature;
    expect(names(ops)).toEqual([sketch, base, a, fillet]);
    // One moved beside a feature goes to that one's side.
    run(ops, "timeline.reorder_many", { features: [a], after: fillet });
    expect(names(ops)).toEqual([sketch, base, fillet, a]);
    expect(at(ops)).toBe(2);
    expectClose(volume(ops), 24000);
    run(ops, "timeline.reorder_many", { features: [a], before: fillet });
    expect(ops.getState().rolledBack).toMatchObject({ position: 2, before: { feature: a } });
    undo(ops);
    expect(ops.getState().rolledBack).toMatchObject({ position: 2, before: { feature: fillet } });
    run(ops, "timeline.reorder_many", { features: [a], after: base });
    expect(at(ops)).toBe(3);
    // With the last one behind it gone, the marker is at the end, and undo brings both back.
    run(ops, "timeline.delete", { features: [fillet] });
    expect(at(ops)).toBeNull();
    undo(ops);
    expect(at(ops)).toBe(3);
  });

  it("holds parameters for the whole design, and reaches the expressions behind the marker", () => {
    const ops = new DesignOps(kernel, solver);
    const base = box(ops).extrude.feature!;
    must(ops.parameters.add({ name: "d", expression: "6" }, meta(ops, "d")));
    run(ops, "solid.hole", { position: [10, 10, 20], direction: [0, 0, -1], diameter: "d" });
    run(ops, "timeline.rollback", { feature: base });
    must(ops.parameters.rename({ name: "d", new_name: "bore" }, meta(ops, "rename")));
    must(ops.parameters.change({ changes: { bore: "10" } }, meta(ops, "wider")));
    expect(at(ops)).toBe(2);
    expectClose(volume(ops), 24000);
    run(ops, "timeline.roll_to_end");
    expectClose(volume(ops), 24000 - Math.PI * 25 * 20);
  });

  it("keeps what is said of the design in force, and puts what is said meanwhile on top", () => {
    const { ops, base } = plate();
    must(ops.component.rename({ component: "root", name: "Plate" }, meta(ops, "name")));
    run(ops, "timeline.rollback", { feature: base });
    expect(ops.getState().rootName).toBe("Plate");
    must(ops.component.rename({ component: "root", name: "Bracket" }, meta(ops, "name again")));
    expect(ops.getState().rootName).toBe("Bracket");
    run(ops, "timeline.roll_to_end");
    expect(ops.getState().rootName).toBe("Bracket");
  });

  it("draws a sketch at the marker, does not move while it is open, and a file saved then can finish it", () => {
    const { ops, base, hole } = plate();
    run(ops, "timeline.rollback", { feature: base });
    const s = must(ops.sketch.create({ plane: "XY", name: "Later" }, meta(ops, "sketch"))).feature;
    must(ops.sketch.rectangleTwoPoint({ p0: [100, 0], p1: [110, 10] }, meta(ops, "rect")));
    no(ops, "timeline.roll_to_end", {}, "Disabled");
    must(ops.parameters.add({ name: "w", expression: "3" }, meta(ops, "a parameter meanwhile")));
    expect(ops.getState().activeSketch).toBe(s);
    const file = reopened(ops);
    expect(file.getState().activeSketch).toBe(s);
    expect(file.getState().steps.filter((x) => x.status !== "ok")).toEqual([]);
    must(file.sketch.finish({}, meta(file, "finish")));
    for (const d of [ops, file]) {
      if (d === ops) must(d.sketch.finish({}, meta(d, "finish")));
      must(d.solid.extrude({ sketch: s, distance: 5 }, meta(d, "extrude")));
      expect(d.getState().bodies.map((b) => b.name)).toHaveLength(2);
    }
    expect(names(ops).indexOf(s)).toBe(names(ops).indexOf(hole) - 2);
  });

  it("draws in a sketch behind what was drawn in it after later features", () => {
    const { ops, sketch } = plate();
    must(ops.sketch.edit({ sketch }, meta(ops, "again")));
    const c = must(ops.sketch.circleCenter({ center: [60, 10], radius: 4 }, meta(ops, "a circle"))).created!.curves[0]!;
    must(ops.sketch.finish({}, meta(ops, "done")));
    run(ops, "timeline.rollback", { feature: sketch });
    must(ops.sketch.edit({ sketch }, meta(ops, "and again")));
    must(ops.sketch.dimension({ entities: [c], value: 12 } as never, meta(ops, "its diameter")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    for (const d of [ops, reopened(ops)]) {
      if (d === ops) run(d, "timeline.roll_to_end");
      expect(d.getState().steps.filter((x) => x.status !== "ok")).toEqual([]);
    }
  });

  it("checks a fillet made a chamfer on the complete design, and gives no name that is taken behind the marker", () => {
    const { ops, sketch, base, fillet } = plate();
    run(ops, "timeline.rollback", { feature: base });
    run(ops, "solid.convert_blend", { features: [fillet] });
    expect(at(ops)).toBe(2);
    run(ops, "timeline.roll_to_end");
    expect(ops.foldedSteps().filter((s) => !s.retracted && s.command === "solid.chamfer")).toHaveLength(1);
    const first = run(ops, "component.create", {}).feature;
    must(ops.solid.box({ length: 5, width: 5, height: 5, name: "In it" }, meta(ops, "a body of it")));
    run(ops, "component.activate", { component: "root" });
    must(ops.sketch.create({ plane: "XY", name: "Later" }, meta(ops, "sketch")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    run(ops, "timeline.rollback", { feature: sketch });
    const second = run(ops, "component.create", {}).feature;
    run(ops, "component.activate", { component: "root" });
    no(ops, "sketch.create", { plane: "XY", name: "later" });
    run(ops, "timeline.roll_to_end");
    const named = (id: string) => ops.getState().components!.find((c) => c.id === id)!.name;
    expect(named(first)).not.toBe(named(second));
  });

  it("tries a change where the marker stands, and looks elsewhere without moving it", () => {
    const { ops, base } = plate();
    run(ops, "timeline.rollback", { feature: base });
    const t = read(ops, "edit.try", { id: "solid.hole", params: hole2 });
    expect(t).toMatchObject({ would: "land" });
    expectClose(t.impact.bodies[0].after.volume_mm3, 24000 - HOLE);
    expect(read(ops, "timeline.roll_to", { position: 4 }).bodies).toHaveLength(1);
    expectClose(read(ops, "timeline.roll_to", { position: 4 }).bodies[0].volume_mm3 ?? 24000 - HOLE - ROUND, 24000 - HOLE - ROUND);
    expect(at(ops)).toBe(2);
    expectClose(volume(ops), 24000);
  });

  it("refuses what works on a component with its whole history", () => {
    const { ops, base } = plate();
    const c = run(ops, "component.create", { name: "Lid" }).feature;
    run(ops, "timeline.rollback", { feature: base });
    expect(no(ops, "component.delete", { component: c }, "Disabled").context).toMatchObject({ satisfiedBy: "timeline.roll_to_end" });
  });
});

describe("the rest of the design while the history is rolled back", () => {
  it("exports what is shown and says so, and stamps no part as the design", () => {
    const { ops } = plate(), whole = read(ops, "file.export_step");
    expect(whole.warnings).toEqual([]);
    run(ops, "timeline.step_back");
    expect(read(ops, "file.export_step").warnings).toEqual([expect.stringContaining("1 of 4 features are left out")]);
    expect(read(ops, "file.save_mesh", { format: "stl" }).warnings).toEqual([expect.stringContaining("rolled back")]);
    expect(refused(ops.read("file.export_step", { stamp: true }), "Disabled").context).toMatchObject({ satisfiedBy: "timeline.roll_to_end" });
    run(ops, "timeline.roll_to_end");
    expect(read(ops, "file.export_step").data).toBe(whole.data);
  });

  it("keeps results of the complete design", () => {
    const { ops } = plate(), whole = read(ops, "timeline.results", { shapes: false });
    run(ops, "timeline.roll_to_start");
    expect(read(ops, "timeline.results", { shapes: false })).toEqual(whole);
    expect(at(ops)).toBe(0);
  });

  it("goes back to what was saved complete, and undo brings the marker back", () => {
    const { ops, base } = plate(), saved = ops.revision;
    run(ops, "solid.hole", hole2);
    run(ops, "timeline.rollback", { feature: base });
    run(ops, "file.revert_saved", { revision: saved });
    expect(at(ops)).toBeNull();
    expectClose(volume(ops), 24000 - HOLE - ROUND);
    undo(ops);
    expect(at(ops)).toBe(2);
    expectClose(volume(ops), 24000);
  });

  it("lets joints and saved positions wait for their parts", () => {
    const ops = new DesignOps(kernel, solver);
    for (const name of ["Base", "Lid"]) {
      run(ops, "component.create", { name, parent: "root" });
      run(ops, "solid.box", { corner: [0, 0, 0], length: 10, width: 10, height: 10, name });
    }
    run(ops, "joint.create", { kind: "slider", a: { occurrence: "Base:1", frame: { origin: [0, 0, 0], z: [0, 0, 1] } }, b: { occurrence: "Lid:1" } });
    run(ops, "component.capture_position", { name: "Shut" });
    const states = () => [read(ops, "joint.list").joints.map((j: any) => j.state ?? j.status), read(ops, "component.positions").positions.map((p: any) => p.state ?? p.status)].flat();
    const before = states();
    expect(before).toHaveLength(2);
    // The lid was made behind the first block: before that, only the base stands.
    run(ops, "timeline.roll_to_start");
    expect(states()).toEqual(["rolled_back", "stale"]);
    expect(no(ops, "component.apply_position", { name: "Shut" }, "Disabled").what).toContain("rolled back");
    run(ops, "timeline.roll_to_end");
    expect(states()).toEqual(before);
  });
});
