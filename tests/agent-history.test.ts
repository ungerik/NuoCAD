// edit.try, timeline.delete, timeline.roll_to and timeline.move_to_group (docs/plans/2027-01-01-agent-command-interfaces.md):
// what a change would do, said before it lands, and history reworked with every cost named.

import { describe, expect, it } from "vitest";
import { DesignOps, type OpResult } from "../src/ops/cadops.js";
import { KernelFailure } from "../src/kernel/types.js";
import { serializeLog } from "../src/log/file.js";
import { RESULTS_FILE } from "../src/project/tree.js";
import { newProject, writeProject } from "../src/project/container.js";
import { box, expectClose, kernel, meta, must, refused, reopened, solver, standIn } from "./support.js";

type Reply = OpResult & Record<string, any>;
const run = (ops: DesignOps, command: string, params: Record<string, unknown>) => must(ops.execute(command, params, meta(ops, command))) as Reply;
const no = (ops: DesignOps, command: string, params: Record<string, unknown>, code = "BadParams") => refused(ops.execute(command, params, meta(ops, command)), code as never);
const read = (ops: DesignOps, command: string, params: Record<string, unknown> = {}) => must(ops.read(command, params)) as any;
const volume = (ops: DesignOps, name: string) => ops.getState().bodies.find((b) => b.name === name)?.measures.volume_mm3 ?? null;
/** Everything a read or a refused change must leave alone. */
const asIs = (ops: DesignOps) => JSON.stringify([ops.entries(), ops.revision, ops.getState().bodies, ops.assets.names?.() ?? null]);
const timeline = (ops: DesignOps) => read(ops, "document.inspect", { timeline: "summary" }).timeline.map((t: any) => t.id) as string[];

/** A 40 × 30 × 20 box, a hole of 6 mm through it, a fillet of a corner edge, and a boss of 8 mm on its top. */
function plate() {
  const ops = new DesignOps(kernel, solver);
  const base = box(ops).extrude.feature!;
  const sketch = ops.foldedSteps().find((s) => s.command === "sketch.create")!.stepId;
  const hole = run(ops, "solid.hole", { position: [10, 10, 20], direction: [0, 0, -1], diameter: 6 }).feature;
  const fillet = run(ops, "solid.fillet", { edges: [{ step: base, role: "side:l1|side:l2" }], radius: 3 }).feature;
  return { ops, sketch, base, hole, fillet };
}
const HOLE = Math.PI * 9 * 20, ROUND = (9 - (Math.PI * 9) / 4) * 20;

describe("edit.try", () => {
  it("says what a change would do, and the call it hands back does exactly that", () => {
    const { ops, hole } = plate();
    const before = asIs(ops);
    const t = read(ops, "edit.try", { amend: hole, params: { diameter: 10 } });
    expect(asIs(ops)).toBe(before);
    expect(t).toMatchObject({ revision: ops.revision, would: "land", harm: false, apply: { tool: "amend", arguments: { step_id: hole, params: { diameter: 10 }, expected_revision: ops.revision } } });
    expect(t.impact.bodies).toHaveLength(1);
    const [b] = t.impact.bodies;
    expect(b).toMatchObject({ body: "Box", change: "changed" });
    expectClose(b.before.volume_mm3, 24000 - HOLE - ROUND);
    expectClose(b.after.volume_mm3, 24000 - Math.PI * 25 * 20 - ROUND);
    must(ops.amend(t.apply.arguments.step_id, t.apply.arguments.params, { intent: "wider", expected_revision: t.apply.arguments.expected_revision, operationId: "applied" }));
    expectClose(volume(ops, "Box"), b.after.volume_mm3);
    // The same trial is of a design that has moved on.
    refused(ops.read("edit.try", { amend: hole, params: { diameter: 12 }, expected_revision: t.revision }), "Conflict");
    refused(ops.amend(hole, { diameter: 12 }, { intent: "stale", expected_revision: t.revision, operationId: "stale" }), "Conflict");
  });

  it("answers a change that would be refused, and one that lands but breaks what comes after", () => {
    const { ops, sketch, base, fillet } = plate();
    const before = asIs(ops);
    const t = read(ops, "edit.try", { id: "solid.fillet", params: { edges: [{ step: base, role: "side:l3|side:l4" }], radius: 500 } });
    expect(t).toMatchObject({ would: "land_unbuilt", harm: true, result: { evaluation: { status: "failed" } }, impact: { bodies: [], features: { breaking: [{ error: expect.any(String) }] } } });
    expect(read(ops, "edit.try", { id: "solid.hole", params: { position: [10, 10, 20], direction: [0, 0, 0], diameter: 6 } })).toMatchObject({ would: "refuse", error: { code: "BadParams" }, impact: { bodies: [], bodies_unchanged: 1 } });
    expect(read(ops, "edit.try", { id: "solid.filet", params: {} })).toMatchObject({ would: "refuse", error: { code: "UnknownCommand" } });
    const gone = read(ops, "edit.try", { retract: sketch });
    expect(gone).toMatchObject({ would: "land", harm: true });
    expect(gone.impact.features.breaking.map((f: any) => f.feature)).toEqual(expect.arrayContaining([base, fillet]));
    expect(gone.impact.bodies).toMatchObject([{ body: "Box", change: "removed", after: null }]);
    expect(asIs(ops)).toBe(before);
  });

  it("tries several commands as one change, and keeps nothing of them", () => {
    const { ops } = plate();
    const before = asIs(ops);
    const t = read(ops, "edit.try", { steps: [{ id: "solid.box", params: { center: [100, 0, 0], length: 10, width: 10, height: 10, name: "Post" } }, { id: "solid.move", params: { bodies: ["Post"], translate: [0, 0, 5] } }] });
    expect(t.error).toBeUndefined();
    expect(t.impact.bodies).toMatchObject([{ body: "Post", change: "created", before: null }]);
    expect(t.impact.features.added).toHaveLength(2);
    expect(t.apply).toMatchObject({ tool: "batch" });
    expect(asIs(ops)).toBe(before);
  });

  it("takes exactly one change", () => {
    const { ops, hole } = plate();
    refused(ops.read("edit.try", {}), "BadParams");
    refused(ops.read("edit.try", { amend: hole, params: {}, retract: hole }), "BadParams");
    refused(ops.read("edit.try", { retract: hole, params: {} }), "BadParams");
    expect(read(ops, "edit.try", { id: "edit.checkpoint" }).would).toBe("refuse");
  });
});

describe("timeline.delete", () => {
  it("deletes what nothing builds on, as one undo", () => {
    const { ops, hole, fillet } = plate();
    const r = run(ops, "timeline.delete", { features: ["Hole1", fillet] });
    expect((r as any).deleted.map((d: any) => d.feature)).toEqual([hole, fillet]);
    expect(r).toMatchObject({ also_deleted: [], impact: { features: { breaking: [] } } });
    expectClose(volume(ops, "Box"), 24000);
    expectClose(volume(reopened(ops), "Box"), 24000);
    must(ops.undo(meta(ops, "back")));
    expectClose(volume(ops, "Box"), 24000 - HOLE - ROUND);
    must(ops.redo(meta(ops, "again")));
    expectClose(volume(ops, "Box"), 24000);
  });

  it("refuses by default where others build on it, with the whole impact and nothing changed", () => {
    const { ops, base, hole, fillet } = plate();
    const before = asIs(ops);
    const e = no(ops, "timeline.delete", { features: [base] });
    expect(e.what).toMatch(/Hole1|Fillet1/);
    const impact = e.context["impact"] as any;
    expect(impact.features.breaking.map((b: any) => b.feature).sort()).toEqual([hole, fillet].sort());
    expect(asIs(ops)).toBe(before);
  });

  it("deletes the dependents too, or keeps them failing, as asked", () => {
    const a = plate();
    const r = run(a.ops, "timeline.delete", { features: [a.sketch], dependents: "delete" });
    expect(r["also_deleted"].map((d: any) => d.feature)).toEqual([a.base, a.hole, a.fillet]);
    expect(r["also_deleted"][0].because).toBeTruthy();
    expect(a.ops.getState().steps.every((s) => s.status === "ok" || s.status === "retracted")).toBe(true);
    must(a.ops.undo(meta(a.ops, "back")));
    expectClose(volume(a.ops, "Box"), 24000 - HOLE - ROUND);
    const b = plate();
    const kept = run(b.ops, "timeline.delete", { features: [b.sketch], dependents: "keep_failing" });
    expect(kept).toMatchObject({ also_deleted: [] });
    expect(kept["impact"].features.breaking.map((x: any) => x.feature)).toContain(b.base);
  });

  it("counts suppressed features that use what goes: refused, deleted or named, as asked", () => {
    const sleeping = () => {
      const p = plate();
      const move = run(p.ops, "solid.move", { bodies: ["Box"], translate: [0, 0, 5] }).feature;
      for (const feature of [p.fillet, move]) run(p.ops, "timeline.suppress", { feature });
      run(p.ops, "timeline.delete", { features: [p.hole] });
      return { ...p, move };
    };
    const { ops, base, move, fillet } = sleeping(), before = asIs(ops), e = no(ops, "timeline.delete", { features: [base] });
    expect(e.what).toMatch(/Fillet1, not built now \(suppressed\), uses Extrude1/);
    expect((e.context["unbuilt"] as any[]).map((u) => u.feature)).toEqual([fillet, move]);
    expect(asIs(ops)).toBe(before);
    const gone = run(ops, "timeline.delete", { features: [base], dependents: "delete" });
    expect(gone["also_deleted"].map((d: any) => d.feature).sort()).toEqual([move, fillet].sort());
    expect(gone["also_deleted"][0].because).toMatch(/suppressed/);
    expect(gone).toMatchObject({ survivors: [], unbuilt: [] });
    expect(timeline(ops)).not.toContain(move);
    const b = sleeping(), kept = run(b.ops, "timeline.delete", { features: [b.base], dependents: "keep_failing" });
    expect(kept).toMatchObject({ survivors: [], also_deleted: [], unbuilt: [{ feature: b.fillet, used: ["Extrude1"], why: "suppressed" }, { feature: b.move }] });
    expect(timeline(b.ops)).toContain(b.move);
  });

  it("takes no body's name for a use of a step", () => {
    const ops = new DesignOps(kernel, solver), put = (name: string, x: number) => run(ops, "solid.box", { corner: [x, 0, 0], length: 1, width: 1, height: 1, name }).feature as string;
    const a = put("A", 0), b = put(a, 5);
    run(ops, "timeline.suppress", { feature: b });
    expect(run(ops, "timeline.delete", { features: [a], dependents: "delete" })).toMatchObject({ also_deleted: [], unbuilt: [] });
    run(ops, "timeline.suppress", { feature: b, suppressed: false });
    expect(ops.getState().bodies).toHaveLength(1);
  });

  it("names a feature that used what is gone and is built all the same", () => {
    const { ops, hole } = plate();
    // A pattern's fillet on the hole's rim goes with the hole; the second body does not.
    run(ops, "solid.box", { center: [100, 0, 0], length: 10, width: 10, height: 10, name: "Post" });
    const r = run(ops, "timeline.delete", { features: [hole] });
    expect(r["survivors"]).toEqual([]);
    expect(r["impact"].bodies_unchanged).toBe(1);
  });

  it("refuses a stale revision and what is no feature", () => {
    const { ops, hole } = plate();
    const at = ops.revision;
    run(ops, "solid.box", { center: [100, 0, 0], length: 10, width: 10, height: 10, name: "Post" });
    refused(ops.execute("timeline.delete", { features: [hole] }, { intent: "late", expected_revision: at, operationId: "late" }), "Conflict");
    expect(no(ops, "timeline.delete", { features: ["Hole9"] }).context["pointer"]).toBe("/features/0");
  });
});

describe("timeline.roll_to", () => {
  it("builds up to a feature and answers a read there, with the head where it was", () => {
    const { ops, hole, base, fillet } = plate();
    const before = asIs(ops);
    const r = read(ops, "timeline.roll_to", { after: base, read: { id: "inspect.measure", params: { body: "Box" } } });
    expect(r).toMatchObject({ position: 2, features: 4, last: { feature: base }, next: { feature: hole }, failed: [], first_failure: null, revision: ops.revision });
    expectClose(r.bodies[0].measures.volume_mm3, 24000);
    expectClose(r.read.value.bodies[0].measures.volume_mm3, 24000);
    expectClose(read(ops, "timeline.roll_to", { before: fillet }).bodies[0].measures.volume_mm3, 24000 - HOLE);
    expect(read(ops, "timeline.roll_to", { position: 0 })).toMatchObject({ bodies: [], last: null });
    expectClose(read(ops, "timeline.roll_to", { position: 4 }).bodies[0].measures.volume_mm3, 24000 - HOLE - ROUND);
    expect(asIs(ops)).toBe(before);
  });

  it("finds the first feature that fails, and builds up to it", () => {
    const { ops, fillet } = plate();
    must(ops.amend(fillet, { radius: 3 }, meta(ops, "the same")));
    const rect = ops.foldedSteps().find((s) => s.command === "sketch.rectangle.two_point")!.stepId;
    // The box gets narrower than the fillet's radius: it no longer fits.
    must(ops.amend(rect, { p1: [40, 2] }, meta(ops, "narrow")));
    const r = read(ops, "timeline.roll_to", { first_failure: true });
    expect(r.first_failure).not.toBeNull();
    expect(r.position).toBe(r.first_failure.position);
    expect(r.failed).toEqual([]);
    expect(r.bodies.length).toBe(1);
  });

  it("reads a parameter with its value now, wherever it was set", () => {
    const { ops, base } = plate();
    must(ops.parameters.add({ name: "h", expression: "35 mm" } as never, meta(ops, "a height")));
    must(ops.amend(base, { distance: "h" }, meta(ops, "by the height")));
    expectClose(read(ops, "timeline.roll_to", { after: base }).bodies[0].measures.volume_mm3, 40 * 30 * 35);
  });

  it("says why a read there is refused, and takes one place", () => {
    const { ops, base } = plate();
    expect(read(ops, "timeline.roll_to", { position: 1, read: { id: "inspect.measure", params: { body: "Box" } } }).read).toMatchObject({ ok: false, error: { code: "BadParams" } });
    refused(ops.read("timeline.roll_to", {}), "BadParams");
    refused(ops.read("timeline.roll_to", { after: base, position: 1 }), "BadParams");
    refused(ops.read("timeline.roll_to", { position: 9 }), "BadParams");
  });
});

describe("timeline.move_to_group", () => {
  const groups = (ops: DesignOps) => read(ops, "document.inspect", {}).groups;

  it("groups neighbours without changing what is built, and undoes and reopens", () => {
    const { ops, hole, fillet } = plate();
    const r = run(ops, "timeline.move_to_group", { features: [hole, fillet], name: "Finish" });
    expect(r).toMatchObject({ name: "Finish", members: [hole, fillet], contiguous: true, evaluation_order: "unchanged" });
    expect(groups(ops)).toMatchObject([{ name: "Finish", features: [hole, fillet], contiguous: true }]);
    expect(groups(reopened(ops))).toEqual(groups(ops));
    // Out again, by null; an empty group is gone.
    run(ops, "timeline.move_to_group", { features: [hole], group: null });
    expect(groups(ops)).toMatchObject([{ features: [fillet] }]);
    run(ops, "timeline.move_to_group", { features: [fillet], group: null });
    expect(groups(ops)).toBeUndefined();
    must(ops.undo(meta(ops, "back")));
    expect(groups(ops)).toMatchObject([{ features: [fillet] }]);
  });

  it("asks before it reorders, says what would move, and reorders when told", () => {
    const { ops, base, hole, fillet } = plate();
    const a = run(ops, "solid.box", { center: [100, 0, 0], length: 10, width: 10, height: 10, name: "A" }).feature;
    const order = timeline(ops), before = asIs(ops);
    const e = no(ops, "timeline.move_to_group", { features: [hole, a], name: "Mixed" });
    expect(e.context).toMatchObject({ between: [{ feature: fillet }], moved: { features: [hole] } });
    expect(asIs(ops)).toBe(before);
    const r = run(ops, "timeline.move_to_group", { features: [hole, a], name: "Mixed", order: "reorder" });
    expect(r).toMatchObject({ contiguous: true, evaluation_order: "changed", members: [hole, a] });
    expect(timeline(ops)).toEqual([order[0], base, fillet, hole, a]);
    expectClose(volume(ops, "Box"), 24000 - HOLE - ROUND);
    must(ops.undo(meta(ops, "back")));
    expect(timeline(ops)).toEqual(order);
    expect(groups(ops)).toBeUndefined();
    const k = run(ops, "timeline.move_to_group", { features: [hole, a], name: "Mixed", order: "keep" });
    expect(k).toMatchObject({ contiguous: false, evaluation_order: "unchanged" });
    expect(timeline(ops)).toEqual(order);
  });

  it("refuses a reorder that would put a feature before what it uses", () => {
    const { ops, sketch, fillet, base } = plate();
    // The sketch cannot go after the extrude built from it, nor the fillet before the body it rounds.
    const e = no(ops, "timeline.move_to_group", { features: [sketch, fillet], name: "Ends", order: "reorder" });
    expect(e.what).toMatch(/keep/);
    expect((e.context["cannot"] as string[]).length).toBe(2);
    expect(timeline(ops)[1]).toBe(base);
  });

  it("drops a deleted feature from its group, and keeps a suppressed one", () => {
    const { ops, hole, fillet } = plate();
    const g = run(ops, "timeline.move_to_group", { features: [hole, fillet], name: "Finish" })["group"];
    run(ops, "timeline.suppress", { feature: hole });
    expect(groups(ops)[0].features).toEqual([hole, fillet]);
    run(ops, "timeline.delete", { features: [hole] });
    expect(groups(ops)[0].features).toEqual([fillet]);
    expect(no(ops, "timeline.move_to_group", { features: [fillet], group: "Nope" }).what).toContain(g);
    expect(no(ops, "timeline.move_to_group", { features: [fillet] }).context["pointer"]).toBe("/name");
  });
});

/** A design file of `ops` as file.save writes it, put in `into` for a read or a change. */
function savedInto(into: DesignOps, ops: DesignOps, results?: "measures" | "shapes", edit: (r: any) => void = () => {}): string {
  const project = newProject(serializeLog(ops.entries(), "2027-01-01T00:00:00.000Z"));
  const files = new Map(project.files);
  for (const [name, bytes] of ops.assets.pick(ops.assetNames())) files.set(name, bytes);
  if (results) {
    const r = structuredClone(read(ops, "timeline.results", { shapes: results === "shapes" }));
    edit(r);
    files.set(RESULTS_FILE, new TextEncoder().encode(JSON.stringify(r)));
  }
  return must(into.assets.add(writeProject({ ...project, files }))).asset;
}

describe("file.revert_saved", () => {
  it("goes back to the file, names what it sets aside, and brings it back later", () => {
    const { ops, hole } = plate();
    const design = savedInto(ops, ops), saved = ops.revision;
    must(ops.amend(hole, { diameter: 10 }, meta(ops, "wider")));
    run(ops, "solid.box", { center: [100, 0, 0], length: 10, width: 10, height: 10, name: "Post" });
    const edited = JSON.stringify(ops.getState().bodies), before = asIs(ops);
    const t = read(ops, "edit.try", { id: "file.revert_saved", params: { design } });
    expect(t).toMatchObject({ would: "land", result: { set_aside_count: 2 } });
    expect(asIs(ops)).toBe(before);
    const r = run(ops, "file.revert_saved", { design });
    expect(r).toMatchObject({ already_there: false, shares_history: "whole", set_aside_count: 2, brought_back_count: 0, set_aside: [{ change: "amend solid.hole", intent: "wider" }, { change: "solid.box" }] });
    expectClose(volume(ops, "Box"), 24000 - HOLE - ROUND);
    expect(ops.getState().bodies).toHaveLength(1);
    // Work goes on, and what was set aside still comes back.
    run(ops, "solid.box", { center: [0, 100, 0], length: 5, width: 5, height: 5, name: "Other" });
    const back = run(ops, r["recover"].id, r["recover"].params);
    expect(JSON.stringify(ops.getState().bodies)).toBe(edited);
    expect(back["set_aside"]).toMatchObject([{ change: "solid.box" }]);
    expect(run(ops, "file.revert_saved", { revision: saved }).revision).toBeGreaterThan(saved);
    expect(run(ops, "file.revert_saved", { design })["already_there"]).toBe(true);
  });

  it("takes a file that went another way from the same steps, as one undo", () => {
    const { ops, hole } = plate();
    const theirs = reopened(ops);
    must(theirs.amend(hole, { diameter: 12 }, meta(theirs, "theirs")));
    must(ops.amend(hole, { diameter: 10 }, meta(ops, "mine")));
    const mine = volume(ops, "Box")!, head = JSON.stringify(ops.getState().bodies);
    const r = run(ops, "file.revert_saved", { design: savedInto(ops, theirs) });
    expect(r).toMatchObject({ shares_history: "part", set_aside: [{ intent: "mine" }], brought_back: [{ intent: "theirs" }] });
    expectClose(volume(ops, "Box"), 24000 - Math.PI * 36 * 20 - ROUND);
    expectClose(volume(reopened(ops), "Box"), 24000 - Math.PI * 36 * 20 - ROUND);
    must(ops.undo(meta(ops, "back")));
    expectClose(volume(ops, "Box"), mine);
    expect(JSON.stringify(ops.getState().bodies)).toBe(head);
    must(ops.redo(meta(ops, "again")));
    expectClose(volume(ops, "Box"), 24000 - Math.PI * 36 * 20 - ROUND);
    run(ops, r["recover"].id, r["recover"].params);
    expectClose(volume(ops, "Box"), mine);
  });

  it("takes a design of another origin whole, and gives the old one back on undo", () => {
    const { ops } = plate();
    const other = new DesignOps(kernel, solver);
    box(other, { name: "Other", distance: 7 });
    const r = run(ops, "file.revert_saved", { design: savedInto(ops, other) });
    expect(r).toMatchObject({ shares_history: "none" });
    expect(ops.getState().bodies.map((b) => b.name)).toEqual(["Other"]);
    must(ops.undo(meta(ops, "back")));
    expect(ops.getState().bodies.map((b) => b.name)).toEqual(["Box"]);
  });

  it("is one change in undo and redo, alone and in a batch, whatever comes after it", () => {
    const ops = new DesignOps(kernel, solver), names = () => ops.getState().bodies.map((b) => b.name);
    const add = (name: string, x: number) => ({ command: "solid.box", params: { corner: [x, 0, 0], length: 1, width: 1, height: 1, name } });
    const put = (name: string, x: number) => run(ops, "solid.box", add(name, x).params);
    put("A", 0);
    const a = ops.revision;
    put("B", 2);
    must(ops.batch([add("C", 4), { command: "file.revert_saved", params: { revision: a } }, add("D", 6)], meta(ops, "all at once")));
    expect(names()).toEqual(["A", "D"]);
    const ended = must(ops.batch([add("G", 12), { command: "file.revert_saved", params: { revision: a } }], meta(ops, "and back"))) as any, back = ended.batch[1].recover.params;
    expect(ended.revision).toBe(ops.revision);
    // What it says of the bodies is what the revert did, not the step before it.
    expect(ended.created_bodies ?? []).not.toContain("G");
    expect(names()).toEqual(["A"]);
    run(ops, "file.revert_saved", back);
    expect(names()).toEqual(["A", "D"]);
    for (const k of [1, 2]) must(ops.undo(meta(ops, `again ${k}`)));
    expect(names()).toEqual(["A", "D"]);
    const through = (from: DesignOps) => {
      const now = () => from.getState().bodies.map((b) => b.name);
      must(from.undo(meta(from, "u1")));
      expect(now()).toEqual(["A", "B"]);
      must(from.redo(meta(from, "r1")));
      expect(now()).toEqual(["A", "D"]);
      must(from.undo(meta(from, "u2")));
      expect(now()).toEqual(["A", "B"]);
    };
    const file = reopened(ops);
    through(ops);
    through(file);
    // Alone: one undo brings back what it set aside, now and after more work is undone.
    run(ops, "file.revert_saved", { revision: a });
    expect(names()).toEqual(["A"]);
    expect(ops.nextUndoRedo().undo).toMatchObject({ command: "file.revert_saved" });
    put("E", 8);
    expect((read(ops, "document.inspect", { history: true })["undo_history"] as { label: string }[]).map((r) => r.label)).toEqual(["solid.box", "file.revert_saved", "solid.box", "solid.box"]);
    must(ops.undo(meta(ops, "no E")));
    expect(names()).toEqual(["A"]);
    must(ops.undo(meta(ops, "no revert")));
    expect(names()).toEqual(["A", "B"]);
    expect(ops.nextUndoRedo().redo).toMatchObject({ command: "file.revert_saved" });
    must(ops.redo(meta(ops, "revert")));
    expect(names()).toEqual(["A"]);
    must(ops.redo(meta(ops, "E")));
    expect(names()).toEqual(["A", "E"]);
    // A batch that ends with it.
    must(ops.batch([add("F", 10), { command: "file.revert_saved", params: { revision: a } }], meta(ops, "back")));
    expect(names()).toEqual(["A"]);
    expect(reopened(ops).getState().bodies.map((b) => b.name)).toEqual(["A"]);
    must(ops.undo(meta(ops, "all of it")));
    expect(names()).toEqual(["A", "E"]);
    // Back to what was undone, and that undone: one row to redo, as one redo brings it all back.
    const other = new DesignOps(kernel, solver);
    for (const [name, x] of [["A", 0], ["B", 2]] as const) run(other, "solid.box", add(name, x).params);
    must(other.undo(meta(other, "no B")));
    run(other, "solid.box", add("C", 4).params);
    run(other, "file.revert_saved", { revision: 2 });
    must(other.undo(meta(other, "back to C")));
    expect((read(other, "document.inspect", { history: true })["redo_history"] as { label: string }[]).map((r) => r.label)).toEqual(["file.revert_saved"]);
    must(other.redo(meta(other, "B again")));
    expect(other.getState().bodies.map((b) => b.name)).toEqual(["A", "B"]);
    // A checkpoint gone back to from beside it: what the revert set aside is no part of what comes back.
    const third = new DesignOps(kernel, solver), one = (name: string, x: number) => run(third, "solid.box", add(name, x).params);
    one("A", 0), one("B", 2), one("B2", 3);
    run(third, "file.revert_saved", { revision: 1 });
    one("C", 4);
    const { checkpoint } = run(third, "edit.checkpoint", {}) as any;
    must(third.undo(meta(third, "no C")));
    one("D", 6);
    run(third, "edit.restore_checkpoint", { checkpoint });
    expect((read(third, "document.inspect", { history: true })["redo_history"] as { intent: string }[]).map((r) => r.intent)).toEqual(["solid.box"]);
    must(third.redo(meta(third, "D")));
    expect(third.getState().bodies.map((b) => b.name)).toEqual(["A", "D"]);
    // To the empty design and back.
    run(ops, "file.revert_saved", { revision: 0 });
    expect(names()).toEqual([]);
    must(ops.undo(meta(ops, "not empty")));
    expect(names()).toEqual(["A", "E"]);
  });

  it("refuses a stale revision, a revision that is none, and no file at all", () => {
    const { ops, hole } = plate();
    const design = savedInto(ops, ops), at = ops.revision;
    must(ops.amend(hole, { diameter: 10 }, meta(ops, "wider")));
    refused(ops.execute("file.revert_saved", { design }, { intent: "late", expected_revision: at, operationId: "late" }), "Conflict");
    const from = ops.revision;
    must(ops.batch([1, 2, 3].map((k) => ({ command: "solid.box", params: { corner: [50 * k, 50, 0], length: 1, width: 1, height: 1, name: `P${k}` } })), meta(ops, "three at once")));
    const inside = no(ops, "file.revert_saved", { revision: from + 1 });
    expect(inside.what).toContain(`lies inside the one from ${from} to ${from + 3}`);
    expect(inside.context["pointer"]).toBe("/revision");
    run(ops, "file.revert_saved", { revision: from });
    expect(no(ops, "file.revert_saved", { revision: 999 }).context["pointer"]).toBe("/revision");
    expect(no(ops, "file.revert_saved", {}).context["pointer"]).toBe("/design");
    expect(no(ops, "file.revert_saved", { design: "mine.nuocad" }).context["pointer"]).toBe("/design");
  });
});

describe("timeline.compare_saved and timeline.use_rebuilt", () => {
  it("finds a save and its rebuild the same, and a body that differs or is missing on either side", () => {
    const { ops } = plate();
    run(ops, "solid.box", { center: [100, 0, 0], length: 10, width: 10, height: 10, name: "Post" });
    const before = asIs(ops);
    expect(read(ops, "timeline.compare_saved", { design: savedInto(ops, ops, "measures") })).toMatchObject({ of: "this_state", agree: true, bodies: [{ status: "same" }, { status: "same" }] });
    const altered = savedInto(ops, ops, "measures", (r) => {
      r.bodies[0].measures.volume_mm3 += 5;
      r.bodies[1].maker = "gone";
    });
    const c = read(ops, "timeline.compare_saved", { design: altered });
    expect(c.agree).toBe(false);
    expect(c.bodies.map((b: any) => [b.body, b.status])).toEqual([["Box", "differs"], ["Post", "missing_in_rebuilt"], ["Post", "missing_in_saved"]]);
    expect(refused(ops.read("timeline.compare_saved", { design: savedInto(ops, ops) }), "BadParams").what).toMatch(/results/);
    expect(JSON.parse(asIs(ops)).slice(0, 3)).toEqual(JSON.parse(before).slice(0, 3));
  });

  it("brings back a body the kernel no longer builds from the save, and lets go of it again", () => {
    const { ops, fillet } = plate();
    const wanted = volume(ops, "Box")!;
    // A kernel that refuses the fillet: what the file was saved with is all there is of the rounded body.
    const worse = DesignOps.fromEntries(standIn({ fillet: () => { throw new KernelFailure("blend", "this kernel rounds nothing", ""); } } as never), solver, ops.entries().map((e) => e.entry));
    const design = savedInto(worse, ops, "shapes");
    const c = read(worse, "timeline.compare_saved", { design });
    expect(c).toMatchObject({ of: "this_state", newly_failing: [fillet], bodies: [{ body: "Box", status: "differs", has_shape: true }] });
    const before = asIs(worse);
    const t = read(worse, "edit.try", { id: "timeline.use_rebuilt", params: { use: "saved", bodies: ["Box"], design } });
    expect(t.would).toBe("land");
    expect(asIs(worse)).toBe(before);
    const r = run(worse, "timeline.use_rebuilt", { use: "saved", bodies: ["Box"], design });
    expect(r["adopted"]).toMatchObject([{ body: "Box", was: "differs" }]);
    expectClose(volume(worse, "Box"), wanted);
    const again = run(worse, "timeline.use_rebuilt", { use: "rebuilt" });
    expect(again["adopted"]).toHaveLength(1);
    expectClose(volume(worse, "Box"), 24000 - HOLE);
    must(worse.undo(meta(worse, "back")));
    expectClose(volume(worse, "Box"), wanted);
    // Nothing is taken from a save any more: there is nothing to do.
    must(worse.redo(meta(worse, "again")));
    const at = worse.revision;
    expect(run(worse, "timeline.use_rebuilt", { use: "rebuilt", bodies: ["Box"] })).toMatchObject({ rebuilt_already: ["Box"], revision: at });
  });

  it("refuses results of another state, and shapes that were not saved", () => {
    const { ops, hole } = plate();
    const measures = savedInto(ops, ops, "measures"), shapes = savedInto(ops, ops, "shapes");
    expect(no(ops, "timeline.use_rebuilt", { use: "saved", bodies: ["Box"], design: measures }).what).toMatch(/shape/);
    expect(no(ops, "timeline.use_rebuilt", { use: "saved", design: shapes }).context["pointer"]).toBe("/bodies");
    must(ops.amend(hole, { diameter: 10 }, meta(ops, "wider")));
    no(ops, "timeline.use_rebuilt", { use: "saved", bodies: ["Box"], design: shapes }, "Disabled");
    expect(read(ops, "timeline.compare_saved", { design: shapes })).toMatchObject({ of: "earlier_state", agree: true });
  });
});

describe("body.remove_history", () => {
  it("leaves no file behind where its batch is refused, or in a preview", () => {
    const ops = new DesignOps(kernel, solver);
    run(ops, "solid.box", { corner: [0, 0, 0], length: 1, width: 1, height: 1, name: "A" });
    refused(ops.batch([{ command: "body.remove_history", params: { body: "A" } }, { command: "solid.box", params: {} }], meta(ops, "no")), "BadParams");
    must(ops.preview((m) => ops.execute("body.remove_history", { body: "A" }, m)));
    expect(ops.assets.names()).toEqual([]);
    run(ops, "body.remove_history", { body: "A" });
    expect(ops.assets.names()).toHaveLength(1);
  });

  it("keeps the exact shape apart from its history, and the original as it was", () => {
    const { ops, hole, base, fillet } = plate();
    must(ops.parameters.add({ name: "bore", expression: "6 mm" } as never, meta(ops, "a bore")));
    must(ops.amend(hole, { diameter: "bore" }, meta(ops, "by the bore")));
    run(ops, "material.assign", { bodies: ["Box"], material: "Steel" });
    const r = run(ops, "body.remove_history", { body: "Box", name: "Frozen" });
    expect(r).toMatchObject({ body: "Frozen", provenance: { body: "Box", maker: base, step: fillet }, no_longer_reads: { parameters: ["bore"] } });
    expect(r["no_longer_reads"].features.map((f: any) => f.feature)).toEqual(expect.arrayContaining([base, hole, fillet]));
    const was = ops.getState().bodies.find((b) => b.name === "Box")!.measures;
    expectClose(r["measures"].volume_mm3, was.volume_mm3!);
    expect(r["measures"].faces).toBe(was.faces);
    must(ops.parameters.change({ changes: { bore: "10 mm" } }, meta(ops, "wider")));
    expectClose(volume(ops, "Box"), 24000 - Math.PI * 25 * 20 - ROUND);
    expectClose(volume(ops, "Frozen"), 24000 - HOLE - ROUND);
    run(ops, "timeline.delete", { features: [base], dependents: "delete" });
    expectClose(volume(ops, "Frozen"), 24000 - HOLE - ROUND);
    expectClose(volume(reopenedWith(ops), "Frozen"), 24000 - HOLE - ROUND);
    // Its own faces serve a later step.
    const top = read(ops, "model.faces", { body: "Frozen" }).faces.find((f: any) => f.plane_normal?.[2] > 0.9).face;
    run(ops, "solid.shell", { faces: [top], thickness: 2 });
    expect(read(ops, "assembly.bom", { mass: true }).without_material).toEqual([]);
  });

  it("names a copy apart, and refuses a body that is none", () => {
    const { ops } = plate();
    expect(run(ops, "body.remove_history", { body: "Box" })["body"]).toBe("Box copy");
    expect(run(ops, "body.remove_history", { body: "Box" })["body"]).toBe("Box copy 2");
    expect(no(ops, "body.remove_history", { body: "Nope" }).context["pointer"]).toBe("/body");
    expect(no(ops, "body.remove_history", { body: "Box", name: "Box copy" }).context["pointer"]).toBe("/name");
    expect(no(ops, "body.remove_history", { body: "Box", component: "nowhere" }).context["pointer"]).toBe("/component");
  });
});

const reopenedWith = (ops: DesignOps) => DesignOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry), { assets: ops.assets.copy() });
