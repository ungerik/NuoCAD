// Paste New of moved work, step PN2 ("Paste New of moved work, as upstream" in
// docs/plans/2026-11-18-extensions-mesh-assemblies.md, decision 68): upstream's component_clone.rs and
// component_clone_external.rs at b01cd9515700. Each copied step lands where it stands now (a component.move_features
// leaves no step in the copy), a move of bodies between two components of the copy is copied with both ends in it, a
// body made in the copy and moved out is removed in the copy where it left ("<body> External Remove") or at the copy's
// end ("Assigned-out bodies"), a copy that would change or remove a body outside it is refused whole, and the reply
// lists what the copy still uses outside (`notices`, code retains_external) and `frozen_bodies` (empty until PN3).

import { describe, expect, it } from "vitest";
import { parseLog, serializeLog } from "../src/log/file.js";
import type { Entry } from "../src/log/document.js";
import { loadableCommands, loadedParamsError, PilotCadOps, type OpResult } from "../src/ops/cadops.js";
import { expectClose, kernel, meta, must, refused, solver } from "./support.js";

const CORNER = "side:l1|side:l2";

/** A 10 × 10 × `h` box with its corner at `x` along X, in the active component. */
function box(ops: PilotCadOps, name: string, x = 0, h = 10): OpResult {
  must(ops.sketch.create({ plane: "XY" }, meta(ops, `a sketch for ${name}`)));
  must(ops.sketch.rectangleTwoPoint({ p0: [x, 0], p1: [x + 10, 10] }, meta(ops, "the outline")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  return must(ops.solid.extrude({ distance: h, name }, meta(ops, name)));
}

/** A cold replay of the log as a file would hold it: serialised, parsed with the loader's checks, replayed. */
function reopen(ops: PilotCadOps): PilotCadOps {
  const parsed = parseLog(serializeLog(ops.entries(), "2026-12-21T00:00:00.000Z"), loadableCommands(), loadedParamsError);
  if (!parsed.ok) throw new Error(parsed.error.what);
  return PilotCadOps.fromEntries(kernel, solver, parsed.log.entries.map((r) => r.entry));
}

/** Each body as [name, component name, volume], sorted by name. */
function bodies(ops: PilotCadOps): [string, string, number][] {
  const s = ops.getState();
  const compName = (c: string | undefined) => (c === "root" ? "root" : s.components!.find((x) => x.id === c)!.name);
  return s.bodies.map((b) => [b.name, compName(b.component), Math.round(b.measures.volume_mm3! * 1e6) / 1e6] as [string, string, number]).sort((a, b) => a[0].localeCompare(b[0]));
}

/** The ops entries the paste landed, after `before` entries: [command, intent, component]. */
function landed(ops: PilotCadOps, before: number): [string, string, string | undefined][] {
  return ops.entries().slice(before).map((r) => r.entry).filter((e): e is Extract<Entry, { kind: "op" }> => e.kind === "op").map((e) => [e.command, e.intent, e.component]);
}

const retained = (r: OpResult) => (r.notices ?? []).filter((n) => n.code === "retains_external").map((n) => n.what);

describe("Paste New of moved work (PN2)", () => {
  // Value: protects=a component made from a body made outside it (component.from_bodies, upstream's frozen snapshot
  // case) is refused whole, naming the body and the move, so the copy no longer takes the original body into itself;
  // fails_when=the copied move_bodies lands and moves the original Block into the copy (the probe of 2026-12-20), or the
  // refusal leaves a half-made copy; why_new=PN2 replaces 738f45e3's unsafe lift of the A1 refusal; seam=cadops
  // pasteNewComponent, pastenew.ts bodyMovesOf; no_claim=the frozen copy itself (PN3).
  it("refuses a component holding a body made outside it, and leaves the original as it was", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, "Block");
    must(ops.component.fromBodies({ bodies: ["Block"] }, meta(ops, "a part of the block")));
    const rev = ops.getState().revision;
    const before = bodies(ops);
    const comps = ops.getState().components!.length;
    const why = refused(ops.component.pasteNew({ component: "Block", translate: [0, 40, 0] }, meta(ops, "a copy")), "BadParams");
    expect(why.what).toMatch(/body Block was made outside Block \(by Extrude1\) and moved in by step \S+: a copy holds it as frozen geometry, not built yet \(PN3 of Paste New of moved work\)/);
    expect(why.context["pointer"]).toBe("/component");
    expect(ops.getState().revision).toBe(rev);
    expect(bodies(ops)).toEqual(before);
    expect(ops.getState().components!.length).toBe(comps);
  });

  // Value: protects=a move of a body between two components inside the copy is copied with both ends in the copy
  // (upstream transfer_into_copy), so the copy's body sits in the copy of the component it was moved to and the
  // original stays put; the copy is independent, undo and redo take it back and bring it again, and a cold replay
  // builds the same; fails_when=the copied move names the original's components or makers, or the copy's body stays in
  // the copy of the component it was made in; why_new=PN2; seam=cadops pasteNewComponent remap; no_claim=placements
  // that differ between the two components (move_bodies refuses those).
  it("copies a move of a body between two components inside the copy", () => {
    const ops = new PilotCadOps(kernel, solver);
    const frame = must(ops.component.create({ name: "Frame" }, meta(ops, "a frame"))).component!;
    must(ops.component.create({ name: "Left", parent: frame }, meta(ops, "its left side")));
    const ex = box(ops, "Block");
    must(ops.component.create({ name: "Right", parent: frame }, meta(ops, "its right side")));
    must(ops.component.moveBodies({ bodies: ["Block"], component: "Right" }, meta(ops, "the block to the right side")));
    const before = bodies(ops);
    const n = ops.entries().length;

    const pasted = must(ops.component.pasteNew({ component: "Frame", translate: [0, 40, 0] }, meta(ops, "a second frame")));
    expect(pasted.frozen_bodies).toEqual([]);
    expect(retained(pasted)).toEqual([]);
    expect(landed(ops, n).map((e) => e[0])).toContain("component.move_bodies");
    const s = ops.getState();
    const copyBody = s.bodies.find((b) => b.name === "Block (2)")!;
    const copyComp = s.components!.find((c) => c.id === copyBody.component)!;
    expect(copyComp.name).toBe("Right");
    expect(copyComp.parent).toBe(pasted.component);
    expect(s.bodies.find((b) => b.name === "Block")!.component).toBe(s.components!.find((c) => c.name === "Right" && c.parent === frame)!.id);
    expectClose(copyBody.measures.volume_mm3!, 1000, 1e-6);

    // Independent: a taller original leaves the copy.
    must(ops.amend(ex.feature, { distance: 20 }, meta(ops, "a taller block")));
    expect(bodies(ops).map((b) => [b[0], b[2]])).toEqual([["Block", 2000], ["Block (2)", 1000]]);
    const cold = reopen(ops);
    expect(bodies(cold)).toEqual(bodies(ops));
    must(ops.edit.undo(meta(ops, "not taller")));
    must(ops.edit.undo(meta(ops, "no copy")));
    expect(bodies(ops)).toEqual(before);
    must(ops.edit.redo(meta(ops, "the copy again")));
    expect(bodies(ops).map((b) => b[0])).toEqual(["Block", "Block (2)"]);
  });

  // Value: protects=a body made in the copied component and moved out of it later is removed in the copy at the
  // move's place in the history, in the copy of the component it left (upstream's "<body> External Remove"), between
  // the copied steps before and after the move; the original body stays where it was moved; undo, redo and a cold
  // replay agree; fails_when=the copy keeps the body (the copy then differs from the original component), the remove
  // lands after the later copied steps, or it names the original's body; why_new=PN2; seam=cadops pasteNewComponent
  // plan, pastenew.ts bodyMovesOf; no_claim=a body that comes back (PN4).
  it("removes, at the move's place, the copy of a body that left the component", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.component.create({ name: "Bracket" }, meta(ops, "a bracket")));
    box(ops, "Block");
    box(ops, "Peg", 20);
    must(ops.component.create({ name: "Holder", parent: "root" }, meta(ops, "a holder")));
    must(ops.component.moveBodies({ bodies: ["Block"], component: "Holder" }, meta(ops, "the block into the holder")));
    must(ops.component.activate({ component: "Bracket" }, meta(ops, "back to the bracket")));
    box(ops, "Late", 40);
    const before = bodies(ops);
    expect(before).toEqual([["Block", "Holder", 1000], ["Late", "Bracket", 1000], ["Peg", "Bracket", 1000]]);
    const n = ops.entries().length;

    const pasted = must(ops.component.pasteNew({ component: "Bracket", translate: [0, 40, 0] }, meta(ops, "a second bracket")));
    expect(retained(pasted)).toEqual([]);
    const ops2 = landed(ops, n);
    // The two boxes, the removal of the block's copy where the block left, then the late box: as the history runs.
    const extrudes = ops2.map((e, i) => [e[0], i] as const).filter(([c]) => c === "solid.extrude" || c === "solid.remove").map(([c]) => c);
    expect(extrudes).toEqual(["solid.extrude", "solid.extrude", "solid.remove", "solid.extrude"]);
    const rm = ops2.find((e) => e[0] === "solid.remove")!;
    expect(rm[1]).toBe("Block External Remove");
    expect(rm[2]).toBe(pasted.component);
    expect(bodies(ops)).toEqual([...before, ["Late (2)", "Bracket (copy)", 1000], ["Peg (2)", "Bracket (copy)", 1000]].sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
    expect(ops.getState().steps.every((s) => s.status === "ok" || s.status === "retracted")).toBe(true);

    expect(bodies(reopen(ops))).toEqual(bodies(ops));
    must(ops.edit.undo(meta(ops, "no copy")));
    expect(bodies(ops)).toEqual(before);
    must(ops.edit.redo(meta(ops, "the copy again")));
    expect(bodies(ops).map((b) => b[0])).toEqual(["Block", "Late", "Late (2)", "Peg", "Peg (2)"]);
  });

  // Value: protects=a body that left the component and came back is refused (upstream freezes it again where it comes
  // back, step PN4), naming both moves, and nothing lands; fails_when=the copy lands without the body or with it twice;
  // why_new=PN2; seam=cadops pasteNewComponent; no_claim=the frozen copy (PN4).
  it("refuses a body that left the component and came back", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.component.create({ name: "Bracket" }, meta(ops, "a bracket")));
    box(ops, "Block");
    must(ops.component.create({ name: "Holder", parent: "root" }, meta(ops, "a holder")));
    must(ops.component.moveBodies({ bodies: ["Block"], component: "Holder" }, meta(ops, "out")));
    must(ops.component.moveBodies({ bodies: ["Block"], component: "Bracket" }, meta(ops, "back")));
    const rev = ops.getState().revision;
    expect(refused(ops.component.pasteNew({ component: "Bracket" }, meta(ops, "a copy")), "BadParams").what).toMatch(/body Block left Bracket .* and came back .*PN4/);
    expect(ops.getState().revision).toBe(rev);
  });

  // Value: protects=a body made by a copied step that is outside the component at the end without a move the copy
  // follows (a move logged without the makers it moved, as older logs hold) is removed at the copy's end (upstream's
  // "Assigned-out bodies", cc 1507); fails_when=the copy keeps a body the original component no longer has;
  // why_new=PN2; seam=cadops pasteNewComponent assignedOut; no_claim=which old logs hold such moves.
  it("removes at the end of the copy a body made in it that is outside the component now", () => {
    const made = new PilotCadOps(kernel, solver);
    must(made.component.create({ name: "Bracket" }, meta(made, "a bracket")));
    box(made, "Block");
    box(made, "Peg", 20);
    must(made.component.create({ name: "Holder", parent: "root" }, meta(made, "a holder")));
    must(made.component.moveBodies({ bodies: ["Block"], component: "Holder" }, meta(made, "the block into the holder")));
    // The move as a log that recorded no makers holds it: replay finds the body by its name.
    const entries = made.entries().map((r) => r.entry).map((e) => (e.kind === "op" && e.command === "component.move_bodies" ? (({ decided: _d, ...rest }) => rest)(e) : e)) as Entry[];
    const ops = PilotCadOps.fromEntries(kernel, solver, entries);
    expect(bodies(ops)).toEqual([["Block", "Holder", 1000], ["Peg", "Bracket", 1000]]);
    const n = ops.entries().length;
    const pasted = must(ops.component.pasteNew({ component: "Bracket", translate: [0, 40, 0] }, meta(ops, "a copy")));
    const last = landed(ops, n).filter((e) => e[0] === "solid.remove");
    expect(last).toEqual([["solid.remove", "Assigned-out bodies", pasted.component]]);
    expect(bodies(ops)).toEqual([["Block", "Holder", 1000], ["Peg", "Bracket", 1000], ["Peg (2)", "Bracket (copy)", 1000]]);
    expect(bodies(reopen(ops))).toEqual(bodies(ops));
    must(ops.edit.undo(meta(ops, "no copy")));
    expect(bodies(ops)).toEqual([["Block", "Holder", 1000], ["Peg", "Bracket", 1000]]);
  });

  // Value: protects=a copy whose step changes or removes a body outside the copy (a step of one component may name
  // another's body, decision 62) is refused whole in upstream's words, naming the step and the body, and lands
  // nothing: a fillet of Motor's edge made in Holder, a remove of Motor's body made in Holder, and a combine in Holder
  // that consumes Motor's body; fails_when=the copy fails with the kernel's "no suitable edges", or a cut/remove lands
  // and changes the original a second time; why_new=PN2; seam=pastenew.ts sourceChangeOf, cadops pasteNewComponent's
  // check after the copy; no_claim=outside steps that change a copied body (PN4, PN5).
  it("refuses a copy that would change or remove a body outside it, landing nothing", () => {
    const setup = () => {
      const ops = new PilotCadOps(kernel, solver);
      must(ops.component.create({ name: "Motor" }, meta(ops, "a motor")));
      const housing = box(ops, "Housing");
      must(ops.component.create({ name: "Holder", parent: "root" }, meta(ops, "a holder")));
      box(ops, "Clamp", 20);
      return { ops, housing };
    };
    const tryPaste = (ops: PilotCadOps) => {
      const rev = ops.getState().revision;
      const before = bodies(ops);
      const why = refused(ops.component.pasteNew({ component: "Holder", translate: [0, 40, 0] }, meta(ops, "a second holder")), "BadParams");
      expect(ops.getState().revision).toBe(rev);
      expect(bodies(ops)).toEqual(before);
      return why.what;
    };

    const a = setup();
    must(a.ops.solid.fillet({ edges: [{ step: a.housing.feature, role: CORNER }], radius: 2 }, meta(a.ops, "round the housing from the holder")));
    expect(tryPaste(a.ops)).toMatch(/copy would modify a source body; external destructive dependencies are not supported: Fillet1 changes Housing, which is not in Holder/);

    const b = setup();
    must(b.ops.solid.remove({ bodies: ["Housing"] }, meta(b.ops, "take the housing away from the holder")));
    expect(tryPaste(b.ops)).toMatch(/copy would remove a source body outside its independent history: Remove1 removes Housing, which is not in Holder/);

    const c = setup();
    must(c.ops.solid.combine({ target: "Clamp", tools: ["Housing"] }, meta(c.ops, "join the housing into the clamp")));
    expect(tryPaste(c.ops)).toMatch(/copy would remove a source body outside its independent history: Combine1 removes Housing/);
  });

  // Value: protects=the reply names what the copy still uses outside, one notice per reference, in upstream's words:
  // a sketch on a face of a body outside, a combine keeping a body outside as its tool, an extrude of a sketch outside;
  // each notice names the copy's step and the step outside, and the copy builds; fails_when=a reference outside goes
  // unreported, is reported twice, or names the original's step for the copy's; why_new=PN2 (upstream's notices,
  // cc 1670-1830); seam=pastenew.ts retainedOf; no_claim=joints and motion across the boundary (not ported).
  it("lists what the copy still uses outside in notices", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.component.create({ name: "Motor" }, meta(ops, "a motor")));
    const housing = box(ops, "Housing");
    must(ops.component.activate({ component: "root" }, meta(ops, "the root")));
    const outline = must(ops.sketch.create({ plane: "XY", name: "Outline" }, meta(ops, "an outline in the root")));
    must(ops.sketch.rectangleTwoPoint({ p0: [40, 0], p1: [50, 10] }, meta(ops, "a square")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.component.create({ name: "Holder", parent: "root" }, meta(ops, "a holder")));
    must(ops.sketch.create({ plane: { face: { step: housing.feature, role: "top" } }, name: "OnTop" }, meta(ops, "on the housing's top")));
    must(ops.sketch.rectangleTwoPoint({ p0: [2, 2], p1: [8, 8] }, meta(ops, "a pad")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 3, name: "Pad" }, meta(ops, "the pad")));
    must(ops.solid.extrude({ sketch: outline.feature, distance: 4, name: "Foot" }, meta(ops, "a foot from the root's outline")));
    must(ops.solid.combine({ target: "Pad", tools: ["Housing"], operation: "cut", keep_tools: true }, meta(ops, "the pad cut by the housing, kept")));
    const pasted = must(ops.component.pasteNew({ component: "Holder", translate: [0, 40, 0] }, meta(ops, "a second holder")));
    expect(retained(pasted)).toEqual([
      "OnTop retains external exact face attachment to Housing (producer Extrude1)",
      "Extrude5 retains an external sketch reference to Outline",
      "Combine2 retains external linked body Housing",
    ]);
    const onTop = pasted.notices!.find((n) => n.what.startsWith("OnTop"))!;
    expect(onTop.entities![1]).toBe(housing.feature);
    expect(onTop.entities![0]).not.toBe(housing.feature);
    expect(ops.getState().steps.every((s) => s.status === "ok")).toBe(true);
    expect(bodies(ops).map((b) => b[0])).toEqual(["Foot", "Foot (2)", "Housing", "Pad", "Pad (2)"]);
  });

  // Value: protects=a self-contained component's copy reports no notices and no frozen bodies, as upstream's
  // `notices: []` (paste_new_keeps_external_hole_and_move_on_owned_component_body); fails_when=a reference inside the
  // copy (the copy's own sketch, extrude or component) is reported as outside; why_new=PN2; seam=pastenew.ts
  // retainedOf; no_claim=the notices of the change report (notices.ts), which a paste of a self-contained part has none of.
  it("reports no notices for a self-contained component", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.component.create({ name: "Part" }, meta(ops, "a part")));
    const a = box(ops, "A");
    must(ops.sketch.create({ plane: { face: { step: a.feature, role: "top" } } }, meta(ops, "on A's top")));
    must(ops.sketch.rectangleTwoPoint({ p0: [2, 2], p1: [8, 8] }, meta(ops, "a pad")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 2, operation: "join" }, meta(ops, "the pad")));
    must(ops.solid.fillet({ edges: [{ step: a.feature, role: CORNER }], radius: 1 }, meta(ops, "a round")));
    const pasted = must(ops.component.pasteNew({ component: "Part", translate: [0, 40, 0] }, meta(ops, "a copy")));
    expect(pasted.notices).toEqual([]);
    expect(pasted.frozen_bodies).toEqual([]);
  });
});
