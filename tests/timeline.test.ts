// timeline.suppress, .reorder_many, .dependents and .compute_all, edit.checkpoint and .restore_checkpoint, and
// document.inspect, .revision and .units (docs/plans/2027-01-01-agent-cad-commands.md, "Document state"). What they
// answer and refuse follows upstream's tests in crates/engine/src/cmd/edit_tests.rs at ca999a7d371d.

import { describe, expect, it } from "vitest";
import { parseLog, serializeLog } from "../src/log/file.js";
import { DesignOps, loadableCommands, loadedParamsError, type OpResult } from "../src/ops/cadops.js";
import { REGISTRY } from "../src/ops/commands/index.js";
import { newProject, writeProject } from "../src/project/container.js";
import { box, expectClose, kernel, meta, must, refused, solver } from "./support.js";

type Reply = OpResult & Record<string, any>;
const run = (ops: DesignOps, command: string, params: Record<string, unknown>) => must(ops.execute(command, params, meta(ops, command))) as Reply;
const no = (ops: DesignOps, command: string, params: Record<string, unknown>, code = "BadParams") => refused(ops.execute(command, params, meta(ops, command)), code as never).what;
const read = (ops: DesignOps, command: string, params: Record<string, unknown> = {}) => must(ops.read(command, params)) as any;
const volume = (ops: DesignOps, name: string) => ops.getState().bodies.find((b) => b.name === name)?.measures.volume_mm3;
const reopened = (ops: DesignOps) => {
  const parsed = parseLog(serializeLog(ops.entries(), "2027-01-01T00:00:00.000Z"), loadableCommands(), loadedParamsError);
  if (!parsed.ok) throw new Error(parsed.error.what);
  return DesignOps.fromEntries(kernel, solver, parsed.log.entries.map((e) => e.entry));
};

/** A 40 × 30 × 20 box drawn as a sketch, a hole through it, and a fillet of one of its edges. */
function plate() {
  const ops = new DesignOps(kernel, solver);
  const base = box(ops).extrude.feature!;
  const hole = run(ops, "solid.hole", { position: [10, 10, 20], direction: [0, 0, -1], diameter: 6 }).feature;
  const fillet = run(ops, "solid.fillet", { edges: [{ step: base, role: "side:l1|side:l2" }], radius: 3 }).feature;
  const sketch = ops.foldedSteps().find((s) => s.command === "sketch.create")!.stepId;
  return { ops, sketch, base, hole, fillet };
}
const HOLE = Math.PI * 9 * 20, ROUND = (9 - (Math.PI * 9) / 4) * 20;

describe("timeline.suppress", () => {
  it("leaves features out and brings them back, each call one undo step", () => {
    const { ops, hole, fillet } = plate();
    expectClose(volume(ops, "Box")!, 24000 - HOLE - ROUND);
    const r = run(ops, "timeline.suppress", { feature: "Hole1" });
    expect(r).toMatchObject({ features: [hole], suppressed: true, failing: [], changed_bodies: ["Box"] });
    expectClose(volume(ops, "Box")!, 24000 - ROUND);
    // All are suppressed unless all already are.
    expect(run(ops, "timeline.suppress", { features: [hole, fillet] })).toMatchObject({ suppressed: true });
    expectClose(volume(ops, "Box")!, 24000);
    expectClose(volume(reopened(ops), "Box")!, 24000);
    expect(run(ops, "timeline.suppress", { features: [hole, "Fillet1"] })).toMatchObject({ suppressed: false });
    expectClose(volume(ops, "Box")!, 24000 - HOLE - ROUND);
    must(ops.undo(meta(ops, "back")));
    expectClose(volume(ops, "Box")!, 24000);
    // Asked for what is so already: nothing is added to the log.
    const before = ops.revision;
    expect(run(ops, "timeline.suppress", { feature: hole, suppressed: true }).revision).toBe(before);
  });

  it("names the features that worked and now fail, and a sketch takes its edits along", () => {
    const { ops, sketch, base } = plate();
    const r = run(ops, "timeline.suppress", { feature: sketch });
    expect(r.failing.map((f: any) => f.feature)).toContain(base);
    expect(r.failing[0]).toMatchObject({ name: "Extrude1", error: expect.stringContaining(sketch) });
    expect(ops.getState().bodies).toEqual([]);
    run(ops, "timeline.suppress", { feature: sketch });
    expectClose(volume(ops, "Box")!, 24000 - HOLE - ROUND);
  });

  it("keeps a deleted step deleted, and a suppressed one may be deleted", () => {
    const { ops, hole, fillet } = plate();
    must(ops.retract(fillet, meta(ops, "no fillet")));
    expect(no(ops, "timeline.suppress", { feature: fillet })).toMatch(/is no feature/);
    run(ops, "timeline.suppress", { feature: hole });
    must(ops.retract(hole, meta(ops, "no hole")));
    expect(no(ops, "timeline.suppress", { feature: hole, suppressed: false })).toMatch(/is no feature/);
    expectClose(volume(ops, "Box")!, 24000);
  });

  it("refuses what is no feature, and says which feature a step belongs to", () => {
    const { ops, sketch, hole } = plate();
    const line = ops.foldedSteps().find((s) => s.command.startsWith("sketch.rectangle"))!.stepId;
    expect(no(ops, "timeline.suppress", { feature: line })).toContain(sketch);
    expect(no(ops, "timeline.suppress", { feature: "Hole7" })).toMatch(/no feature Hole7/);
    expect(no(ops, "timeline.suppress", {})).toMatch(/feature/);
    run(ops, "timeline.suppress", { feature: hole });
    expect(refused(ops.amend(hole, { diameter: 8 }, meta(ops, "wider")), "BadParams").what).toMatch(/suppressed/);
  });
});

describe("timeline.reorder_many", () => {
  it("moves features, and what is built follows the new order", () => {
    const { ops, hole, fillet } = plate();
    const r = run(ops, "timeline.reorder_many", { features: ["Fillet1"], before: "Hole1" });
    expect(r).toMatchObject({ features: [fillet], reordered: true, position: 2 });
    const order = () => read(ops, "document.inspect", { timeline: "summary" }).timeline.map((t: any) => t.id);
    expect(order().slice(2)).toEqual([fillet, hole]);
    expectClose(volume(ops, "Box")!, 24000 - HOLE - ROUND);
    expect(read(reopened(ops), "document.inspect", { timeline: "summary" }).timeline.map((t: any) => t.id)).toEqual(order());
    must(ops.undo(meta(ops, "back")));
    expect(order().slice(2)).toEqual([hole, fillet]);
    // Where it is already: nothing is added to the log.
    expect(run(ops, "timeline.reorder_many", { features: [fillet], after: hole })).toMatchObject({ reordered: false, revision: ops.revision });
  });

  it("refuses a place before what a feature uses, and lists what broke with allow_errors", () => {
    const { ops, base, sketch } = plate();
    expect(no(ops, "timeline.reorder_many", { features: [base], position: 0 })).toMatch(/Extrude1/);
    expect(ops.getState().steps.every((s) => s.status === "ok")).toBe(true);
    const r = run(ops, "timeline.reorder_many", { features: [sketch], position: 9, allow_errors: true });
    expect(r.broken.map((b: any) => b.feature)).toContain(base);
    must(ops.undo(meta(ops, "back")));
    expectClose(volume(ops, "Box")!, 24000 - HOLE - ROUND);
  });

  // Value: protects=an import's own step stands after the steps it made, so a feature moved before the import goes before
  // those too; fails_when=the move goes before the import's own step alone; seam=moveOf.
  it("moves a feature before all of a linked design", () => {
    const part = new DesignOps(kernel, solver);
    run(part, "solid.box", { length: 5, width: 5, height: 5, name: "Part" });
    const ops = new DesignOps(kernel, solver);
    const { asset } = must(ops.addAsset(writeProject(newProject(serializeLog(part.entries(), "2027-01-01T00:00:00.000Z")))));
    const first = run(ops, "solid.box", { length: 20, width: 10, height: 5, name: "First" }).feature!;
    const link = run(ops, "component.insert_design", { path: asset }).feature!;
    const last = run(ops, "solid.box", { corner: [50, 0, 0], length: 1, width: 1, height: 1, name: "Last" }).feature!;
    const made = ops.foldedSteps().filter((s) => s.owner === link).map((s) => s.stepId);
    expect(made.length).toBeGreaterThan(0);
    // Right before the link already.
    expect(run(ops, "timeline.reorder_many", { features: [first], before: link })).toMatchObject({ reordered: false });
    expect(run(ops, "timeline.reorder_many", { features: [last], before: link })).toMatchObject({ reordered: true, position: 1 });
    expect(ops.foldedSteps().map((s) => s.stepId)).toEqual([first, last, ...made, link]);
  });

  it("takes exactly one place, and not one beside a feature it moves", () => {
    const { ops, hole, fillet } = plate();
    expect(no(ops, "timeline.reorder_many", { features: [hole] })).toMatch(/exactly one/);
    expect(no(ops, "timeline.reorder_many", { features: [hole], after: fillet, position: 1 })).toMatch(/exactly one/);
    expect(no(ops, "timeline.reorder_many", { features: [hole, fillet], after: fillet })).toMatch(/not itself moved/);
  });
});

describe("timeline.dependents and timeline.compute_all", () => {
  it("says what a delete would take along and break, and changes nothing", () => {
    const { ops, sketch, base, fillet } = plate();
    const revision = ops.revision;
    const r = read(ops, "timeline.dependents", { feature: sketch });
    expect(r).toMatchObject({ feature: sketch, deleted_with_it: [] });
    expect(r.would_fail.map((f: any) => f.feature)).toEqual(expect.arrayContaining([base, fillet]));
    expect(read(ops, "timeline.dependents", { feature: "Hole1" })).toMatchObject({ would_fail: [], deleted_with_it: [] });
    expect(ops.revision).toBe(revision);
    expectClose(volume(ops, "Box")!, 24000 - HOLE - ROUND);
  });

  it("builds the design from nothing and finds it the same", () => {
    const { ops, sketch } = plate();
    expect(read(ops, "timeline.compute_all")).toMatchObject({ features: 4, errors: 0, failed: [], same: true, differs: [] });
    run(ops, "timeline.suppress", { feature: sketch });
    const r = read(ops, "timeline.compute_all");
    expect(r).toMatchObject({ features: 4, same: true });
    expect(r.errors).toBe(r.failed.length);
    expect(r.errors).toBeGreaterThan(0);
  });
});

describe("timeline.compute_all's comparison", () => {
  it("says when a body came out elsewhere with the same size", () => {
    const at = (x: number) => ({ bodies: 1, faces: 6, edges: 12, volume_mm3: 1, area_mm2: 6, bbox: { min: [x, 0, 0], max: [x + 1, 1, 1] } });
    const body = { body: {} }, state = { steps: [], bodies: new Map([["Box", body]]) };
    const doc = { state, folded: { steps: [], retracted: new Set() }, replayer: { measure: () => at(0) }, rebuilt: () => ({ ms: 1, state: { steps: [] }, bodies: new Map([["Box", at(2)]]) }) };
    const r = must(REGISTRY.get("timeline.compute_all")!.read!({} as never, doc as never) as never) as any;
    expect(r).toMatchObject({ same: false, differs: [{ name: "Box" }] });
  });
});

describe("edit.checkpoint", () => {
  it("goes back with the undo history, and redo brings back what came after", () => {
    const { ops, hole } = plate();
    const c = run(ops, "edit.checkpoint", {}).checkpoint as number;
    must(ops.amend(hole, { diameter: 10 }, meta(ops, "wider")));
    run(ops, "timeline.suppress", { feature: "Fillet1" });
    const back = run(ops, "edit.restore_checkpoint", { checkpoint: c, keep: true });
    expect(back).toMatchObject({ checkpoint: c, went_back: true });
    expectClose(volume(ops, "Box")!, 24000 - HOLE - ROUND);
    expect(ops.nextUndoRedo().undo).toMatchObject({ command: "solid.fillet" });
    must(ops.redo(meta(ops, "forward again")));
    expectClose(volume(ops, "Box")!, 24000 - Math.PI * 25 * 20);
    run(ops, "edit.restore_checkpoint", { checkpoint: c });
    // Used up.
    expect(no(ops, "edit.restore_checkpoint", { checkpoint: c })).toMatch(/none is kept/);
  });

  it("tells the same next undo and redo everywhere, from before the checkpoint and from beside it", () => {
    const agree = (ops: DesignOps) => {
      const said = ops.nextUndoRedo(), r = read(ops, "document.inspect", { history: true });
      expect([r.undo_history[0]?.label ?? null, r.redo_history[0]?.label ?? null]).toEqual([said.undo?.command ?? null, said.redo?.command ?? null]);
      return said;
    };
    const { ops } = plate();
    const c = run(ops, "edit.checkpoint", {}).checkpoint as number, whole = volume(ops, "Box");
    for (let i = 0; i < 20 && agree(ops).undo; i++) must(ops.undo(meta(ops, "back")));
    expect(ops.getState().bodies).toEqual([]);
    // Forward to it over the undos: as the redos would, which leaves none.
    run(ops, "edit.restore_checkpoint", { checkpoint: c, keep: true });
    expect(volume(ops, "Box")).toBe(whole);
    expect(agree(ops).redo).toBeNull();
    refused(ops.redo(meta(ops, "nothing to redo")), "Disabled");
    // From an edit made beside it: redo goes back to that edit, and names it alone.
    must(ops.undo(meta(ops, "back")));
    run(ops, "solid.box", { corner: [100, 0, 0], length: 5, width: 5, height: 5, name: "Other" });
    run(ops, "edit.restore_checkpoint", { checkpoint: c, keep: true });
    expect(agree(ops).redo).toMatchObject({ command: "solid.box" });
    must(ops.redo(meta(ops, "to the other")));
    expect(agree(ops)).toMatchObject({ undo: { command: "solid.box" }, redo: null });
  });

  it("redoes an undo made after going back to a checkpoint beside it", () => {
    const ops = new DesignOps(kernel, solver), names = () => ops.getState().bodies.map((b) => b.name).join("");
    const add = (name: string) => run(ops, "solid.box", { corner: [0, 0, 0], length: 5, width: 5, height: 5, name });
    const keep = () => run(ops, "edit.checkpoint", {}).checkpoint as number, to = (checkpoint: number) => run(ops, "edit.restore_checkpoint", { checkpoint, keep: true });
    const undo = () => must(ops.undo(meta(ops, "back"))), redo = () => must(ops.redo(meta(ops, "again")));
    add("A");
    const a = keep();
    add("B");
    const ab = keep();
    add("C");
    const abc = keep();
    to(a);
    add("D");
    const ad = keep();
    to(ab);
    to(ad);
    to(ab);
    to(a);
    add("E");
    const ae = keep();
    to(ab);
    to(ad);
    to(abc);
    expect(names()).toBe("ABC");
    undo();
    expect(names()).toBe("AB");
    redo();
    expect(names()).toBe("ABC");
    // Any walk over the checkpoints: an undo is taken back by the next redo.
    const stops = [a, ab, abc, ad, ae];
    for (let k = 0, x = 7; k < 60; k++) {
      x = (x * 1103515245 + 12345) % 2147483648;
      to(stops[x % stops.length]!);
      const was = names();
      if (x % 3 === 0) undo(), redo();
      expect(names()).toBe(was);
      // Gone to where it stands: nothing changes.
      const next = ops.nextUndoRedo();
      to(stops[x % stops.length]!);
      expect(ops.nextUndoRedo()).toEqual(next);
    }
    expect(reopened(ops).nextUndoRedo()).toEqual(ops.nextUndoRedo());
  });

  it("redoes as before after a section change was left behind", () => {
    const { ops } = plate();
    const c = run(ops, "edit.checkpoint", {}).checkpoint as number;
    must(ops.undo(meta(ops, "back")));
    run(ops, "inspect.section", { plane: "XY", offset: 5 });
    refused(ops.redo(meta(ops, "past the section")), "Disabled");
    run(ops, "edit.restore_checkpoint", { checkpoint: c, keep: true });
    must(ops.undo(meta(ops, "back again")));
    must(ops.redo(meta(ops, "and forward")));
    expectClose(volume(ops, "Box")!, 24000 - HOLE - ROUND);
  });

  it("keeps the latest 16 of a user's, which internal ones do not push out, and forgets one alone", () => {
    const ops = new DesignOps(kernel, solver);
    const first = run(ops, "edit.checkpoint", {}).checkpoint as number;
    for (let i = 0; i < 20; i++) run(ops, "edit.checkpoint", { internal: true });
    for (let i = 0; i < 15; i++) run(ops, "edit.checkpoint", {});
    expect(run(ops, "edit.restore_checkpoint", { checkpoint: first, keep: true })).toMatchObject({ went_back: true });
    expect(run(ops, "edit.checkpoint", {}).dropped).toEqual([first]);
    expect(run(ops, "edit.restore_checkpoint", { checkpoint: first + 22, forget: true })).toMatchObject({ went_back: false });
    expect(no(ops, "edit.restore_checkpoint", { checkpoint: first + 22 })).toMatch(/a checkpoint of this session/);
    expect(no(ops, "edit.restore_checkpoint", { checkpoint: first + 23, forget: true, keep: true })).toMatch(/forget/);
  });

  it("is refused in a batch and by a stale revision", () => {
    const { ops, hole } = plate();
    const c = run(ops, "edit.checkpoint", {}).checkpoint as number;
    const stale = meta(ops, "back");
    must(ops.amend(hole, { diameter: 10 }, meta(ops, "wider")));
    refused(ops.execute("edit.restore_checkpoint", { checkpoint: c }, stale), "Conflict");
    expect(refused(ops.batch([{ command: "edit.checkpoint" }], meta(ops, "a batch")), "BadParams").what).toMatch(/checkpoint/);
  });
});

describe("document.inspect, document.revision and document.units", () => {
  it("lists bodies and features, paged and brief", () => {
    const { ops, sketch, hole } = plate();
    run(ops, "timeline.suppress", { feature: hole });
    const all = read(ops, "document.inspect", { measure: true, sketch_counts: true, history: true });
    expect(all).toMatchObject({ units: "mm", revision: ops.revision, open_sketch: null, components: 0, conflicts: 0 });
    expect(all.timeline.map((t: any) => [t.name, t.type, t.status])).toEqual([["Sketch1", "Sketch", "ok"], ["Extrude1", "Extrude", "ok"], ["Hole1", "Hole", "suppressed"], ["Fillet1", "Fillet", "ok"]]);
    expect(all.timeline[0]).toMatchObject({ id: sketch, points: expect.any(Number), constraints: expect.any(Number) });
    expectClose(all.bodies[0].measures.volume_mm3, 24000 - ROUND);
    expect(all.undo_history[0]).toMatchObject({ label: "timeline.suppress", entries: 1 });
    expect(all.redo_history).toEqual([]);
    const page = read(ops, "document.inspect", { timeline: "summary", bodies: "names", offset: 1, limit: 2 });
    expect(page).toMatchObject({ bodies: [], bodies_total: 1, bodies_truncated: false, timeline_total: 4, timeline_truncated: true, truncated: true });
    expect(page.timeline.map((t: any) => Object.keys(t))).toEqual([["id", "name", "type"], ["id", "name", "type", "suppressed"]]);
    must(ops.undo(meta(ops, "back")));
    expect(read(ops, "document.inspect", { history: true, timeline: false, bodies: false }).redo_history).toEqual([{ label: "timeline.suppress", intent: "timeline.suppress", entries: 1 }]);
  });

  it("tells a change from a read, and one design from another", () => {
    const { ops } = plate();
    const was = read(ops, "document.revision");
    read(ops, "document.inspect");
    expect(read(ops, "document.revision")).toEqual(was);
    must(ops.undo(meta(ops, "back")));
    expect(read(ops, "document.revision")).toEqual({ document_id: was.document_id, revision: was.revision + 1 });
    expect(read(reopened(ops), "document.revision").document_id).not.toBe(was.document_id);
  });

  it("changes the unit lengths are shown in, and no size", () => {
    const { ops } = plate();
    const before = volume(ops, "Box");
    expect(run(ops, "document.units", { units: "in" })).toMatchObject({ units: "in", was: "mm" });
    expect(volume(ops, "Box")).toBe(before);
    expect(read(ops, "document.inspect").units).toBe("in");
    expect(read(reopened(ops), "document.inspect").units).toBe("in");
    const sketch = ops.foldedSteps()[0]!.stepId;
    expect(read(ops, "sketch.export_dxf", { sketch, units: "design" }).dxf).toMatch(/\$INSUNITS\s+70\s+1\s/);
    must(ops.undo(meta(ops, "back")));
    expect(read(ops, "document.inspect").units).toBe("mm");
    expect(no(ops, "document.units", { units: "furlong" })).toMatch(/units/);
  });
});
