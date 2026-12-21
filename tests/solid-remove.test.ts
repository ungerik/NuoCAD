// solid.remove (step PN1 of "Paste New of moved work, as upstream" in docs/plans/2026-11-18-extensions-mesh-assemblies.md,
// decision 68): upstream's Remove at b01cd9515700 (crates/engine/src/cmd/features_more.rs 88 and 1178,
// crates/doc/src/eval_more.rs 151). The named bodies leave the design at the step's place in the history; each is bound
// by the step that made it, so a rename keeps the step (owner rule "references survive renames"), and a body of another
// component may be named (A2, decision 62) while the step stays in its own component.

import { describe, expect, it } from "vitest";
import { parseLog, serializeLog } from "../src/log/file.js";
import { loadableCommands, loadedParamsError, PilotCadOps, type OpResult } from "../src/ops/cadops.js";
import type { ComponentListResult } from "../src/ops/commands/component.list.js";
import { kernel, meta, must, refused, solver } from "./support.js";

/** A 10 × 10 × `h` box with its corner at `x` along X, in the active component. */
function box(ops: PilotCadOps, name: string, x = 0, h = 10): OpResult {
  must(ops.sketch.create({ plane: "XY" }, meta(ops, `a sketch for ${name}`)));
  must(ops.sketch.rectangleTwoPoint({ p0: [x, 0], p1: [x + 10, 10] }, meta(ops, "the outline")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  return must(ops.solid.extrude({ distance: h, name }, meta(ops, name)));
}

/** Three boxes A, B and C side by side in the root. */
function threeBoxes(): { ops: PilotCadOps; a: OpResult; b: OpResult; c: OpResult } {
  const ops = new PilotCadOps(kernel, solver);
  const a = box(ops, "A", 0);
  const b = box(ops, "B", 20);
  const c = box(ops, "C", 40);
  return { ops, a, b, c };
}

const remove = (ops: PilotCadOps, bodies: unknown, intent = "remove bodies") => ops.execute("solid.remove", { bodies } as Record<string, unknown>, meta(ops, intent));
const names = (ops: PilotCadOps) => ops.getState().bodies.map((b) => b.name);
const stepOf = (ops: PilotCadOps, id: string) => ops.getState().steps.find((s) => s.stepId === id)!;

/** A cold replay of the log as a file would hold it: serialised, parsed with the loader's checks, replayed. */
function reopen(ops: PilotCadOps): PilotCadOps {
  const parsed = parseLog(serializeLog(ops.entries(), "2026-12-21T00:00:00.000Z"), loadableCommands(), loadedParamsError);
  if (!parsed.ok) throw new Error(parsed.error.what);
  return PilotCadOps.fromEntries(kernel, solver, parsed.log.entries.map((r) => r.entry));
}

describe("solid.remove (PN1)", () => {
  // Value: protects=upstream's Remove takes the named bodies out of the design at its step and leaves the others, one
  // body or several in one step, reported as removed_bodies and recorded by their makers; fails_when=a removed body
  // stays, another body goes, or the step records names only (a rename would lose it); why_new=PN1 ports solid.remove;
  // seam=cadops solid.remove, replay.ts case solid.remove; no_claim=the browser's Remove item (a UI test).
  it("removes one body, then several, and records each by the step that made it", () => {
    const { ops, a, b, c } = threeBoxes();
    const one = must(remove(ops, ["A"], "remove A"));
    expect(one.removed_bodies).toEqual(["A"]);
    expect(names(ops)).toEqual(["B", "C"]);
    expect(stepOf(ops, one.feature).status).toBe("ok");
    expect(ops.entries().map((r) => r.entry).find((e) => e.kind === "op" && e.stepId === one.feature)).toMatchObject({ command: "solid.remove", params: { bodies: ["A"] }, decided: { bodies: [a.feature] } });

    const two = must(remove(ops, ["C", "B"], "remove the rest"));
    expect([...two.removed_bodies].sort()).toEqual(["B", "C"]);
    expect(names(ops)).toEqual([]);
    expect(ops.entries().map((r) => r.entry).find((e) => e.kind === "op" && e.stepId === two.feature)).toMatchObject({ decided: { bodies: [c.feature, b.feature] } });
    // Upstream's feature name: Remove<n>, numbered among the removes (document.rs 5838).
    const list = must(ops.read("component.list", {})) as ComponentListResult;
    expect(JSON.stringify(list)).toContain("Remove2");
  });

  // Value: protects=a removed body is gone for the steps after the remove: a new step naming it is refused, and an
  // amend of the remove that takes a body a later combine uses fails that combine naming the remove (as a combine's
  // consumed tool does); fails_when=the body lingers in the state or replay reads it after the remove;
  // why_new=PN1; seam=replay namedBody and buildBodies settle (consumed, bodyHistory), cadops knownBody;
  // no_claim=what Paste New does with a removal (PN2 onward).
  it("is gone for later steps: a new step naming it is refused, and a later step that used it fails", () => {
    const { ops, c } = threeBoxes();
    const r = must(remove(ops, ["C"], "remove C"));
    expect(refused(ops.solid.combine({ target: "A", tools: ["C"] }, meta(ops, "join the removed body")), "BadParams").what).toMatch(/tools\/0/);
    const join = must(ops.solid.combine({ target: "A", tools: ["B"] }, meta(ops, "join B into A")));
    expect(stepOf(ops, join.feature).status).toBe("ok");
    // The remove now takes B, which the combine after it joins: the combine fails, naming the remove.
    must(ops.amend(r.feature, { bodies: ["B"] }, meta(ops, "remove B instead")));
    const failed = stepOf(ops, join.feature);
    expect(failed.status).toBe("failed");
    expect(failed.error).toContain(`body B is gone: step ${r.feature} removed it`);
    expect(names(ops)).toEqual(["A", "C"]);
    expect(stepOf(ops, c.feature).status).toBe("ok");
  });

  // Value: protects=the remove is bound to the body's maker, so renaming the body (an amend of the extrude's name) after
  // the remove landed keeps the body removed, and the browser's names show the new name; a body renamed before the
  // remove is removed under its new name; fails_when=replay finds the body by the name in the params and fails or skips
  // it after a rename; why_new=owner rule "references survive renames" (2026-12-10); seam=replay namedBody by maker,
  // cadops removeDecision and foldedSteps bodyNames; no_claim=renames of components.
  it("keeps removing a body renamed after it and removes one renamed before it", () => {
    const { ops, a, b } = threeBoxes();
    const r = must(remove(ops, ["A"], "remove A"));
    must(ops.amend(a.feature, { name: "Spare" }, meta(ops, "rename A after the remove")));
    expect(stepOf(ops, r.feature).status).toBe("ok");
    expect(names(ops)).toEqual(["B", "C"]);
    expect(ops.foldedSteps().find((s) => s.stepId === r.feature)!.bodyNames).toEqual({ bodies: ["Spare"] });

    must(ops.amend(b.feature, { name: "Middle" }, meta(ops, "rename B")));
    const r2 = must(remove(ops, ["Middle"], "remove it by its new name"));
    expect(r2.removed_bodies).toEqual(["Middle"]);
    expect(names(ops)).toEqual(["C"]);
    expect(reopen(ops).getState().bodies.map((x) => x.name)).toEqual(["C"]);
  });

  // Value: protects=A2's rule for Remove: a step in the root may remove a body of another component (decision 62), and
  // the step stays in the root; undo brings the body back to its component; fails_when=the remove is refused for a body
  // outside the active component, or lands in the body's component; why_new=PN1 needs it for Paste New's
  // "<body> External Remove"; seam=cadops removeBodiesError, replay buildBodies; no_claim=a remove inside a copy (PN2).
  it("removes a body of another component, and the step stays in its own", () => {
    const ops = new PilotCadOps(kernel, solver);
    const motor = must(ops.component.create({ name: "Motor" }, meta(ops, "the motor part"))).component!;
    box(ops, "Housing");
    must(ops.component.activate({ component: "root" }, meta(ops, "back to the root")));
    box(ops, "Plate", 30, 2);
    const r = must(remove(ops, ["Housing"], "remove the motor's housing from the root"));
    expect(r.removed_bodies).toEqual(["Housing"]);
    expect(names(ops)).toEqual(["Plate"]);
    const step = stepOf(ops, r.feature);
    expect(step.status).toBe("ok");
    expect(step.component).toBeUndefined();
    must(ops.edit.undo(meta(ops, "undo the remove")));
    expect(ops.getState().bodies.find((b) => b.name === "Housing")?.component).toBe(motor);
  });

  // Value: protects=the refusals in upstream's wording, before anything lands: an empty list ("`bodies` must list
  // bodies"), an unknown body ("no body `<b>`"), a body twice, a key Remove does not take, an open sketch;
  // fails_when=a refused remove lands a failed step, or the refusal says nothing an agent can act on; why_new=PN1;
  // seam=cadops paramsError and removeBodiesError; no_claim=hostile values (hostile-params.test.ts covers the schema).
  it("refuses an empty list, an unknown body, a body twice, an unknown key and an open sketch", () => {
    const { ops } = threeBoxes();
    const revision = ops.getState().revision;
    expect(refused(remove(ops, []), "BadParams").what).toContain("`bodies` must list bodies");
    expect(refused(ops.execute("solid.remove", {}, meta(ops, "no bodies")), "BadParams").what).toContain("`bodies` must list bodies");
    expect(refused(remove(ops, ["A", "Nope"]), "BadParams").what).toContain("no body `Nope`");
    expect(refused(remove(ops, ["A", "A"]), "BadParams").what).toContain("each body once");
    expect(refused(ops.execute("solid.remove", { bodies: ["A"], name: "RemoveA" }, meta(ops, "a feature name")), "BadParams").what).toContain("/name");
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch left open")));
    refused(remove(ops, ["A"]), "Disabled");
    must(ops.sketch.cancel({}, meta(ops, "cancel it")));
    expect(ops.getState().revision).toBeGreaterThan(revision);
    expect(names(ops)).toEqual(["A", "B", "C"]);
    // An amend is refused the same way, naming the step.
    const r = must(remove(ops, ["A"]));
    expect(refused(ops.amend(r.feature, { bodies: [] }, meta(ops, "empty")), "BadParams").what).toContain("`bodies` must list bodies");
    expect(refused(ops.amend(r.feature, { bodies: ["Nope"] }, meta(ops, "unknown")), "BadParams").what).toContain("no body `Nope`");
  });

  // Value: protects=undo, redo, retract and amend of a remove: undo and retract bring the bodies back, redo takes them
  // again, an amend changes which bodies go (a kept name keeps its maker), and a cold replay of the saved log builds the
  // same design; fails_when=the body history or the memo keeps a removed body after undo, or the log does not load;
  // why_new=PN1; seam=log fold, replay memo (buildBodies) and cadops amendDecision; no_claim=Paste New's use of it.
  it("undoes, redoes, retracts, amends and replays cold", () => {
    const { ops, a, c } = threeBoxes();
    const r = must(remove(ops, ["A", "B"], "remove A and B"));
    expect(names(ops)).toEqual(["C"]);
    must(ops.edit.undo(meta(ops, "undo")));
    expect(names(ops)).toEqual(["A", "B", "C"]);
    must(ops.edit.redo(meta(ops, "redo")));
    expect(names(ops)).toEqual(["C"]);

    // A kept name keeps the maker it recorded; a new one records its own.
    must(ops.amend(r.feature, { bodies: ["A", "C"] }, meta(ops, "keep B, remove C")));
    expect(names(ops)).toEqual(["B"]);
    const amended = ops.foldedSteps().find((s) => s.stepId === r.feature)!;
    expect(amended.params["bodies"]).toEqual(["A", "C"]);
    expect(decidedOf(ops, r.feature)).toEqual({ bodies: [a.feature, c.feature] });

    const cold = reopen(ops);
    expect(cold.getState().bodies.map((x) => x.name)).toEqual(["B"]);
    expect(cold.getState().steps.every((s) => s.status === "ok")).toBe(true);

    must(ops.retract(r.feature, meta(ops, "take the remove back")));
    expect(names(ops)).toEqual(["A", "B", "C"]);
    expect(reopen(ops).getState().bodies.map((x) => x.name)).toEqual(["A", "B", "C"]);
  });
});

/** The decision the log's entries leave for `stepId`: the last amend's that records one, else the op's. */
function decidedOf(ops: PilotCadOps, stepId: string): unknown {
  let d: unknown;
  for (const { entry: e } of ops.entries()) if ((e.kind === "op" || e.kind === "amend") && e.stepId === stepId && "decided" in e && e.decided !== undefined) d = e.decided;
  return d;
}
