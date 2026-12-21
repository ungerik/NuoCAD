// Paste New of moved work, step PN2 ("Paste New of moved work, as upstream" in
// docs/plans/2026-11-18-extensions-mesh-assemblies.md, decision 68): upstream's component_clone.rs and
// component_clone_external.rs at b01cd9515700. Each copied step lands where it stands now (a component.move_features
// leaves no step in the copy), a move of bodies between two components of the copy is copied with both ends in it, a
// body made in the copy and moved out is removed in the copy where it left ("<body> External Remove") or at the copy's
// end ("Assigned-out bodies"), a copy that would change or remove a body outside it is refused whole, and the reply
// lists what the copy still uses outside (`notices`, code retains_external) and `frozen_bodies`. Step PN3: a body made
// outside the copied tree and moved into it is copied as frozen geometry, a STEP snapshot imported as "<body> Base",
// the copied steps' references to its faces, edges and corners given the snapshot's.

import { describe, expect, it } from "vitest";
import { parseLog, serializeLog } from "../src/log/file.js";
import type { Entry } from "../src/log/document.js";
import { AssetStore } from "../src/ops/assets.js";
import { loadableCommands, loadedParamsError, PilotCadOps, type OpResult } from "../src/ops/cadops.js";
import type { ComponentPropertiesResult } from "../src/ops/commands/component.properties.js";
import { stlBinary } from "../src/ops/stl.js";
import { weldMesh } from "../src/mesh/trimesh.js";
import { expectClose, kernel, meta, must, refused, solver } from "./support.js";

const CORNER = "side:l1|side:l2";

/** A 10 × 10 × `h` box with its corner at `x` along X, in the active component. */
function box(ops: PilotCadOps, name: string, x = 0, h = 10): OpResult {
  must(ops.sketch.create({ plane: "XY" }, meta(ops, `a sketch for ${name}`)));
  must(ops.sketch.rectangleTwoPoint({ p0: [x, 0], p1: [x + 10, 10] }, meta(ops, "the outline")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  return must(ops.solid.extrude({ distance: h, name }, meta(ops, name)));
}

/** A cold replay of the log as a file would hold it: serialised, parsed with the loader's checks, replayed with the
 *  assets a save keeps (assetNames) in a store of its own, as Open loads them. */
function reopen(ops: PilotCadOps): PilotCadOps {
  const parsed = parseLog(serializeLog(ops.entries(), "2026-12-21T00:00:00.000Z"), loadableCommands(), loadedParamsError);
  if (!parsed.ok) throw new Error(parsed.error.what);
  const assets = new AssetStore();
  expect(assets.load(ops.assets.pick(ops.assetNames()))).toEqual([]);
  return PilotCadOps.fromEntries(kernel, solver, parsed.log.entries.map((r) => r.entry), { assets });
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

/** A body as the world shows it: its first place's measures from component.properties of the root. */
function world(ops: PilotCadOps, name: string): ComponentPropertiesResult["bodies"][number] {
  const all = must(ops.read("component.properties", { component: "root" })) as ComponentPropertiesResult;
  const b = all.bodies.find((x) => x.name === name);
  if (!b) throw new Error(`no body ${name} in the world: ${all.bodies.map((x) => x.name).join(", ")}`);
  return b;
}

/** `copy` measures as `original` does, moved by `by`: volume, area, faces and the world box. */
function expectMovedCopy(ops: PilotCadOps, original: string, copy: string, by: readonly [number, number, number]) {
  const a = world(ops, original);
  const b = world(ops, copy);
  expectClose(b.volume_mm3!, a.volume_mm3!, 1e-9);
  expectClose(b.area_mm2, a.area_mm2, 1e-9);
  expect(b.faces).toBe(a.faces);
  expectClose(b.bbox.min, a.bbox.min.map((x, i) => x + by[i]!), 1e-9);
  expectClose(b.bbox.max, a.bbox.max.map((x, i) => x + by[i]!), 1e-9);
}

/** A 40 × 30 × 5 plate at the origin in the active component, named Plate. */
function plate(ops: PilotCadOps): OpResult {
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "the plate's outline")));
  must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "40 by 30")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  return must(ops.solid.extrude({ distance: 5, name: "Plate" }, meta(ops, "the plate")));
}

/** A boss of radius 5 and height 5 joined onto `on`'s top at (20, 15). */
function boss(ops: PilotCadOps, on: OpResult): OpResult {
  must(ops.sketch.create({ plane: { face: { step: on.feature, role: "top" } } }, meta(ops, "on the plate's top")));
  must(ops.sketch.circleCenter({ center: [20, 15], radius: 5 }, meta(ops, "the boss")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  return must(ops.solid.extrude({ distance: 5, operation: "join" }, meta(ops, "the boss joined")));
}

/** The copy's step of `command` in component `component`. */
function stepIn(ops: PilotCadOps, command: string, component: string): Extract<Entry, { kind: "op" }> {
  const e = ops.entries().map((r) => r.entry).find((x): x is Extract<Entry, { kind: "op" }> => x.kind === "op" && x.command === command && x.component === component);
  if (!e) throw new Error(`no ${command} in ${component}`);
  return e;
}

describe("Paste New of moved work (PN3): frozen snapshots", () => {
  // Value: protects=the kernel's STEP writer and reader keep a body's faces in its topology order (a box, a filleted
  // body, one with a hole's cylinder wall), so an import's `f<k>` is the k-th face of the body written; fails_when=OCCT
  // reorders faces on the round trip (the snapshot's rebinding then still matches by place, but this property is what
  // the plan's face numbering assumes) or moves a face's centre; why_new=PN3's face rebinding; seam=replicad.ts writeStep,
  // readStep; no_claim=faces split at a seam by the reader (none here).
  it("writes and reads a body's faces back in their order", () => {
    const ops = new PilotCadOps(kernel, solver);
    const b = box(ops, "Block");
    const check = () => {
      const body = ops.displayBodies().find((x) => x.name === "Block")!.body;
      const text = kernel.writeStep("Block independent base", [{ name: "Block", body }]);
      const read = kernel.readStep(new TextEncoder().encode(text), "z");
      expect(read.shapes.length).toBe(1);
      const before = kernel.topology(body).faces;
      const after = read.shapes[0]!.topology.faces;
      expect(after.map((f) => f.role)).toEqual(before.map((_, k) => `f${k + 1}`));
      before.forEach((f, k) => {
        expectClose(after[k]!.center, f.center, 1e-9);
        expectClose(after[k]!.normal, f.normal, 1e-9);
      });
      expect(read.shapes[0]!.topology.edges.length).toBe(kernel.topology(body).edges.length);
      return before.length;
    };
    expect(check()).toBe(6);
    must(ops.solid.fillet({ edges: [{ step: b.feature, role: CORNER }], radius: 2 }, meta(ops, "a round")));
    expect(check()).toBe(7);
    must(ops.solid.hole({ position: [5, 5, 10], diameter: 4, targets: ["Block"] }, meta(ops, "a hole through it")));
    expect(check()).toBeGreaterThanOrEqual(8);
  });

  // Value: protects=upstream's reassigned_body_is_an_independent_base_feature: a component made from a body made
  // outside it (component.from_bodies) is copied as an import of the body's STEP snapshot, "Block Base" first in the
  // copy, the entering move not copied; frozen_bodies names the original body as upstream does; the copy measures as
  // the original moved by the paste; an amend of the original's extrude leaves the copy; the snapshot is an asset the
  // save keeps, a cold replay from the saved log and assets builds the same, undo and redo agree; fails_when=the copied
  // move takes the original body into the copy (the probe of 2026-12-20), the copy follows the original's history, or
  // the asset is not saved; why_new=PN3; seam=cadops pasteNewComponent, the replayer's file.import_body;
  // no_claim=bodies changed outside after they came in (PN4).
  it("copies a body made outside as an independent frozen import", () => {
    const ops = new PilotCadOps(kernel, solver);
    const ex = box(ops, "Block");
    const part = must(ops.component.fromBodies({ bodies: ["Block"] }, meta(ops, "a part of the block"))).components![0]!.component;
    const before = bodies(ops);
    const n = ops.entries().length;
    const pasted = must(ops.component.pasteNew({ component: "Block", translate: [0, 40, 0] }, meta(ops, "a copy")));
    expect(pasted.frozen_bodies).toEqual(["Block"]);
    expect(pasted.notices).toEqual([]);
    expect(landed(ops, n)).toEqual([
      ["component.create", "a copy (component.create)", undefined],
      ["file.import_body", "Block Base", pasted.component],
      ["component.rename", "a copy", pasted.component],
    ]);
    const base = stepIn(ops, "file.import_body", pasted.component!);
    expect(base.params).toMatchObject({ path: expect.stringMatching(/^assets\/[0-9a-f]{64}\.step$/), solid: 1, name: "Block (2)" });
    expect(ops.assetNames()).toEqual([base.params["path"]]);
    expect(bodies(ops)).toEqual([...before, ["Block (2)", "Block (copy)", 1000]]);
    expect(ops.getState().bodies.find((b) => b.name === "Block")!.component).toBe(part);
    expectMovedCopy(ops, "Block", "Block (2)", [0, 40, 0]);

    must(ops.amend(ex.feature, { distance: 20 }, meta(ops, "a taller block")));
    expect(bodies(ops).map((b) => [b[0], b[2]])).toEqual([["Block", 2000], ["Block (2)", 1000]]);
    const cold = reopen(ops);
    expect(bodies(cold)).toEqual(bodies(ops));
    expect(cold.getState().steps.every((s) => s.status === "ok" || s.status === "retracted")).toBe(true);
    must(ops.edit.undo(meta(ops, "not taller")));
    must(ops.edit.undo(meta(ops, "no copy")));
    expect(bodies(ops)).toEqual(before);
    // An undone import's file stays: a redo reads it.
    expect(ops.assets.has(String(base.params["path"]))).toBe(true);
    must(ops.edit.redo(meta(ops, "the copy again")));
    expectMovedCopy(ops, "Block", "Block (2)", [0, 40, 0]);
  });

  // Value: protects=upstream's deleting_an_independent_base_keeps_the_copied_component: taking the copy's base import
  // away leaves the copied component and its placement, only its body goes; fails_when=the import is locked like an
  // insert's or takes its component with it; why_new=PN3; seam=the standalone file.import_body step; no_claim=none.
  it("keeps the copied component when its base import is taken away", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, "Block");
    must(ops.component.fromBodies({ bodies: ["Block"] }, meta(ops, "a part of the block")));
    const pasted = must(ops.component.pasteNew({ component: "Block", translate: [0, 40, 0] }, meta(ops, "a copy")));
    const base = stepIn(ops, "file.import_body", pasted.component!);
    const comps = ops.getState().components!.length;
    const occs = ops.getState().occurrences!.length;
    must(ops.retract(base.stepId, meta(ops, "no base")));
    expect(ops.getState().components!.length).toBe(comps);
    expect(ops.getState().occurrences!.length).toBe(occs);
    expect(bodies(ops).map((b) => b[0])).toEqual(["Block"]);
  });

  // Value: protects=upstream's reassigned_plate_fillet_copy_keeps_editable_independent_geometry: a fillet made in the
  // component after the move, on an edge of the moved plate, is copied onto the snapshot's edge (named f<i>|f<j>) and
  // builds the same rounded plate; the copy's fillet amends on its own and the original's length on its own; undo,
  // redo and a cold replay agree; fails_when=the copied fillet still names the original extrude's edge (the copy then
  // rounds nothing, or the original), or the copy's edge is another one; why_new=PN3's rebinding; seam=pastenew.ts
  // rebindOnSnapshots; no_claim=parameters (upstream's are per feature; NuoCAD amends the step).
  it("copies a fillet on the moved body onto the snapshot's edge, editable on its own", () => {
    const ops = new PilotCadOps(kernel, solver);
    const p = plate(ops);
    const lid = must(ops.component.create({ name: "Lid", activate: false }, meta(ops, "a lid"))).component!;
    must(ops.component.moveBodies({ bodies: ["Plate"], component: lid }, meta(ops, "the plate into the lid")));
    must(ops.component.activate({ component: lid }, meta(ops, "work in the lid")));
    const fillet = must(ops.solid.fillet({ edges: [{ step: p.feature, role: "side:l1|top" }], radius: 2 }, meta(ops, "round the front top edge")));
    const check = (o: PilotCadOps, name: string, length: number, radius: number, y: number) => {
      const b = world(o, name);
      const removed = radius * radius * (1 - Math.PI / 4);
      expectClose(b.volume_mm3!, length * (30 * 5 - removed), 1e-9);
      expectClose(b.area_mm2, 2 * (length * 30 + length * 5 + 30 * 5) - 2 * radius * length + (Math.PI / 2) * radius * length - 2 * removed, 1e-9);
      expect(b.faces).toBe(7);
      expectClose(b.bbox.min, [0, y, 0], 1e-9);
      expectClose(b.bbox.max, [length, y + 30, 5], 1e-9);
    };
    check(ops, "Plate", 40, 2, 0);
    const n = ops.entries().length;
    const pasted = must(ops.component.pasteNew({ component: lid, translate: [0, -60, 0] }, meta(ops, "a second lid")));
    expect(pasted.frozen_bodies).toEqual(["Plate"]);
    expect(retained(pasted)).toEqual([]);
    expect(landed(ops, n).map((e) => e[0])).toEqual(["component.create", "file.import_body", "solid.fillet", "component.rename"]);
    const base = stepIn(ops, "file.import_body", pasted.component!);
    const copied = stepIn(ops, "solid.fillet", pasted.component!);
    expect(copied.params["edges"]).toEqual([{ step: base.stepId, role: expect.stringMatching(/^f\d+\|f\d+$/) }]);
    check(ops, "Plate (2)", 40, 2, -60);
    check(ops, "Plate", 40, 2, 0);
    must(ops.edit.undo(meta(ops, "no copy")));
    check(ops, "Plate", 40, 2, 0);
    expect(bodies(ops).map((b) => b[0])).toEqual(["Plate"]);
    must(ops.edit.redo(meta(ops, "the copy again")));
    check(ops, "Plate (2)", 40, 2, -60);

    must(ops.amend(copied.stepId, { radius: 1 }, meta(ops, "a smaller round on the copy")));
    check(ops, "Plate (2)", 40, 1, -60);
    check(ops, "Plate", 40, 2, 0);
    must(ops.amend(p.feature, { distance: 5 }, meta(ops, "the same plate")));
    void fillet;
    const cold = reopen(ops);
    expect(cold.getState().steps.every((s) => s.status === "ok" || s.status === "retracted")).toBe(true);
    check(cold, "Plate", 40, 2, 0);
    check(cold, "Plate (2)", 40, 1, -60);
  });

  // Value: protects=upstream's reassigned_join_fillet_copy_preserves_external_and_owned_faces: a boss joined onto the
  // plate outside the lid before the move (its edge then named by the outside join) and one joined in the lid after it
  // (its sketch on the plate's top rebound to the snapshot's face, its target the copy's plate) both copy with a fillet
  // round the boss's foot that builds the same and amends on its own; fails_when=the outside join's edge or the
  // plate's top is left naming the original, or the copy's join lands on the original plate; why_new=PN3;
  // seam=pastenew.ts rebindOnSnapshots (an edge by its midpoint, a face by a point inside it); no_claim=none.
  it("copies a fillet round a boss joined outside before the move or inside after it", () => {
    for (const inside of [false, true]) {
      const ops = new PilotCadOps(kernel, solver);
      const p = plate(ops);
      let join = inside ? undefined : boss(ops, p);
      const lid = must(ops.component.create({ name: "Lid", activate: false }, meta(ops, "a lid"))).component!;
      must(ops.component.moveBodies({ bodies: ["Plate"], component: lid }, meta(ops, "the plate into the lid")));
      must(ops.component.activate({ component: lid }, meta(ops, "work in the lid")));
      if (inside) join = boss(ops, p);
      const foot = `${p.feature}:${join!.feature}:side:c1|${p.feature}:top`;
      must(ops.solid.fillet({ edges: [{ step: join!.feature, role: foot }], radius: 1 }, meta(ops, "round the boss's foot")));
      const volume = (r: number) => 6000 + Math.PI * 125 + 2 * Math.PI * ((5 + r) * r * r * (1 - Math.PI / 4) - r ** 3 / 6);
      expectClose(world(ops, "Plate").volume_mm3!, volume(1), 1e-6);
      const pasted = must(ops.component.pasteNew({ component: lid, translate: [0, -60, 0] }, meta(ops, "a second lid")));
      expect(pasted.frozen_bodies).toEqual(["Plate"]);
      expect(retained(pasted)).toEqual([]);
      expectMovedCopy(ops, "Plate", "Plate (2)", [0, -60, 0]);
      const copied = stepIn(ops, "solid.fillet", pasted.component!);
      const base = stepIn(ops, "file.import_body", pasted.component!).stepId;
      if (!inside) expect((copied.params["edges"] as { step: string }[])[0]!.step).toBe(base);
      else expect(stepIn(ops, "sketch.create", pasted.component!).params["plane"]).toEqual({ face: { step: base, role: expect.stringMatching(/^f\d+$/) } });
      must(ops.amend(copied.stepId, { radius: 0.5 }, meta(ops, "a smaller round on the copy")));
      expectClose(world(ops, "Plate (2)").volume_mm3!, volume(0.5), 1e-6);
      expectClose(world(ops, "Plate").volume_mm3!, volume(1), 1e-6);
      const cold = reopen(ops);
      expect(cold.getState().steps.every((s) => s.status === "ok" || s.status === "retracted")).toBe(true);
      expectClose(world(cold, "Plate (2)").volume_mm3!, volume(0.5), 1e-6);
      expectClose(world(cold, "Plate").volume_mm3!, volume(1), 1e-6);
    }
  });

  // Value: protects=a body moved in with a hole through it (a cylinder wall the outside hole step made) is frozen with
  // the hole, and a fillet in the component round the hole's rim (an edge of the outside hole step, a circle) is rebound
  // onto the snapshot and builds the same; fails_when=the hole's cylinder face or its rim edge is not found on the
  // snapshot, or the copy's rim is another circle; why_new=PN3 (curved faces); seam=rebindOnSnapshots; no_claim=none.
  it("freezes a body with a hole and rebinds a fillet round the hole's rim", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, "Block", 0, 10);
    const hole = must(ops.solid.hole({ position: [5, 5, 10], diameter: 4, targets: ["Block"] }, meta(ops, "a hole through it")));
    const part = must(ops.component.fromBodies({ bodies: ["Block"] }, meta(ops, "a part of the block"))).components![0]!.component;
    must(ops.component.activate({ component: part }, meta(ops, "in the part")));
    const st = (ops as unknown as { state: { steps: readonly { stepId: string; topology?: { edges: readonly { role: string; midpoint: number[] }[] } }[] } }).state;
    const rim = st.steps.find((s) => s.stepId === hole.feature)!.topology!.edges.find((e) => Math.abs(e.midpoint[2]! - 10) < 1e-9 && Math.hypot(e.midpoint[0]! - 5, e.midpoint[1]! - 5) < 2.5)!;
    must(ops.solid.fillet({ edges: [{ step: hole.feature, role: rim.role }], radius: 0.5 }, meta(ops, "round the hole's rim")));
    const pasted = must(ops.component.pasteNew({ component: part, translate: [30, 0, 0] }, meta(ops, "a copy")));
    expect(pasted.frozen_bodies).toEqual(["Block"]);
    expectMovedCopy(ops, "Block", "Block (2)", [30, 0, 0]);
    expect(world(ops, "Block").volume_mm3!).toBeLessThan(1000 - Math.PI * 4 * 10);
    expect(bodies(reopen(ops))).toEqual(bodies(ops));
  });

  // Value: protects=a sketch on the plate's top made after a boss outside covered the point replay reads the face at
  // (replay finds the face again as the one face in its plane) is rebound to the snapshot's top the same way, and the pad
  // on it copies; fails_when=the rebinding looks only at the point and refuses, or picks the boss's top; why_new=PN3;
  // seam=rebindRefs's flat-face fallback; no_claim=the cylinder fallback (an emboss wrapped round a wall).
  it("rebinds a face whose inside point a boss outside covered", () => {
    const ops = new PilotCadOps(kernel, solver);
    const p = plate(ops);
    boss(ops, p);
    const lid = must(ops.component.fromBodies({ bodies: ["Plate"] }, meta(ops, "a lid of the plate"))).components![0]!.component;
    must(ops.component.activate({ component: lid }, meta(ops, "work in the lid")));
    must(ops.sketch.create({ plane: { face: { step: p.feature, role: "top" } } }, meta(ops, "on the plate's top again")));
    must(ops.sketch.rectangleTwoPoint({ p0: [2, 2], p1: [8, 8] }, meta(ops, "a pad")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 2, operation: "join" }, meta(ops, "the pad joined")));
    expectClose(world(ops, "Plate").volume_mm3!, 6000 + Math.PI * 125 + 72, 1e-9);
    const pasted = must(ops.component.pasteNew({ component: lid, translate: [0, -60, 0] }, meta(ops, "a second lid")));
    expect(retained(pasted)).toEqual([]);
    expectMovedCopy(ops, "Plate", "Plate (2)", [0, -60, 0]);
    expect(ops.getState().steps.every((s) => s.status === "ok" || s.status === "retracted")).toBe(true);
  });

  // Value: protects=a sketch on a face of a copied fillet of the frozen body, a face the fillet kept under the
  // extrude's role (`top`), is rebound onto the copy's fillet's own name for it (the snapshot's `f<k>`), and the pad on
  // it copies; fails_when=the copy's sketch looks for `top` on the copy's fillet, which names its faces after the
  // snapshot; why_new=PN3; seam=cadops pasteNewComponent rebinding target; no_claim=none.
  it("rebinds a face a copied step kept from the frozen body", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, "Block");
    const ex = ops.getState().steps.find((s) => s.command === "solid.extrude")!;
    const part = must(ops.component.fromBodies({ bodies: ["Block"] }, meta(ops, "a part"))).components![0]!.component;
    must(ops.component.activate({ component: part }, meta(ops, "in the part")));
    const round = must(ops.solid.fillet({ edges: [{ step: ex.stepId, role: CORNER }], radius: 2 }, meta(ops, "a round")));
    must(ops.sketch.create({ plane: { face: { step: round.feature, role: "top" } } }, meta(ops, "on the rounded block's top")));
    must(ops.sketch.rectangleTwoPoint({ p0: [4, 4], p1: [8, 8] }, meta(ops, "a pad")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 2, operation: "join" }, meta(ops, "the pad joined")));
    const pasted = must(ops.component.pasteNew({ component: part, translate: [30, 0, 0] }, meta(ops, "a copy")));
    const fillet = stepIn(ops, "solid.fillet", pasted.component!);
    expect(stepIn(ops, "sketch.create", pasted.component!).params["plane"]).toEqual({ face: { step: fillet.stepId, role: expect.stringMatching(/^f\d+$/) } });
    expectMovedCopy(ops, "Block", "Block (2)", [30, 0, 0]);
  });

  // Value: protects=a copied step's role that names the faces of copied steps by their ids (a join's boss edge,
  // `<plate>:<join>:side:c1|<plate>:top`) is given the copy's ids, so Paste New of a part with a fillet round a joined
  // boss builds (it failed before PN3 with "edge … does not exist", A1's remap replacing whole strings only);
  // fails_when=a role keeps the original's ids; why_new=found while porting upstream's join fillet test;
  // seam=cadops pasteNewComponent remap (STEP_IDS_IN); no_claim=none.
  it("gives the copy's ids to a role that names copied steps", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.component.create({ name: "Lid" }, meta(ops, "a lid")));
    const p = plate(ops);
    const j = boss(ops, p);
    must(ops.solid.fillet({ edges: [{ step: j.feature, role: `${p.feature}:${j.feature}:side:c1|${p.feature}:top` }], radius: 1 }, meta(ops, "round the boss's foot")));
    const pasted = must(ops.component.pasteNew({ component: "Lid", translate: [0, -60, 0] }, meta(ops, "a second lid")));
    expect(pasted.frozen_bodies).toEqual([]);
    expectMovedCopy(ops, "Plate", "Plate (2)", [0, -60, 0]);
  });

  // Value: protects=a paste refused after its snapshot was written (here a face the rebinding cannot find, the kernel's
  // reads made to miss) lands nothing and lets the snapshot's asset go, so a save holds no file no step names;
  // fails_when=the asset stays in the store after the refusal, or the refusal leaves a half copy; why_new=PN3;
  // seam=cadops pasteNewComponent letGo, dropAsset; no_claim=a batch whose later call fails (the asset is let go but
  // stays held until the design closes).
  it("lets the snapshot's asset go when the paste is refused after writing it", () => {
    const ops = new PilotCadOps(kernel, solver);
    const p = plate(ops);
    const lid = must(ops.component.fromBodies({ bodies: ["Plate"] }, meta(ops, "a lid of the plate"))).components![0]!.component;
    must(ops.component.activate({ component: lid }, meta(ops, "work in the lid")));
    must(ops.sketch.create({ plane: { face: { step: p.feature, role: "top" } } }, meta(ops, "on the plate's top")));
    must(ops.sketch.rectangleTwoPoint({ p0: [2, 2], p1: [8, 8] }, meta(ops, "a pad")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const held = () => (ops.assets as unknown as { held: Map<string, Uint8Array> }).held.size;
    const replayer = (ops as unknown as { replayer: { facesAtPoint: unknown; faceNormal: unknown } }).replayer;
    replayer.facesAtPoint = () => [];
    replayer.faceNormal = () => null;
    const rev = ops.getState().revision;
    const why = refused(ops.component.pasteNew({ component: lid, translate: [0, -60, 0] }, meta(ops, "a second lid")), "BadParams");
    expect(why.what).toMatch(/cannot be copied onto the frozen copy: face top of Extrude1 is not on the copy's Plate/);
    expect(ops.getState().revision).toBe(rev);
    expect(held()).toBe(0);
    expect(ops.assetNames()).toEqual([]);
  });

  // Value: protects=upstream's external_transfer_entry_and_internal_rotated_transfer_clone_once, as NuoCAD's moves allow
  // (between components placed alike): a body that came into A from outside and was then moved to B, both inside the
  // copied Assembly, is frozen once where it came in (in A's copy) and the move to B is copied, so the copy's body ends in
  // B's copy; fails_when=it is frozen in B and moved again, or frozen twice; why_new=PN3; seam=cadops pasteNewComponent
  // plan (a frozen import after its component's create); no_claim=differently placed components (move_bodies refuses).
  it("freezes a body where it came in and copies a later move inside the copy", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, "Foreign");
    const assembly = must(ops.component.create({ name: "Assembly" }, meta(ops, "an assembly"))).component!;
    const a = must(ops.component.create({ name: "A", parent: assembly }, meta(ops, "A"))).component!;
    must(ops.component.moveBodies({ bodies: ["Foreign"], component: a }, meta(ops, "in from outside")));
    const b = must(ops.component.create({ name: "B", parent: assembly }, meta(ops, "B"))).component!;
    must(ops.component.moveBodies({ bodies: ["Foreign"], component: b }, meta(ops, "on to B")));
    const n = ops.entries().length;
    const pasted = must(ops.component.pasteNew({ component: assembly, translate: [20, 0, 0] }, meta(ops, "a second assembly")));
    expect(pasted.frozen_bodies).toEqual(["Foreign"]);
    const made = landed(ops, n);
    expect(made.filter((e) => e[0] === "file.import_body").length).toBe(1);
    expect(made.filter((e) => e[0] === "component.move_bodies").length).toBe(1);
    const s = ops.getState();
    const copyBody = s.bodies.find((x) => x.name === "Foreign (2)")!;
    expect(s.components!.find((c) => c.id === copyBody.component)!).toMatchObject({ name: "B", parent: pasted.component });
    const baseComp = s.components!.find((c) => c.id === stepIn(ops, "file.import_body", made.find((e) => e[0] === "file.import_body")![2]!).component)!;
    expect(baseComp.name).toBe("A");
    expectMovedCopy(ops, "Foreign", "Foreign (2)", [20, 0, 0]);
    expect(bodies(reopen(ops))).toEqual(bodies(ops));
  });

  // Value: protects=upstream's suppressed_external_entry_does_not_supply_clone_baseline: a move into the part that was
  // retracted is not the entry; the live one is, and the copy is frozen there once; fails_when=the retracted move counts
  // as a second entry (refused as moved in and out) or as the cut; why_new=PN3; seam=pastenew.ts bodyMovesOf (live
  // moves only); no_claim=none.
  it("takes the live move as the entry, not a retracted one", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, "Foreign");
    const part = must(ops.component.create({ name: "Part", parent: "root", activate: false }, meta(ops, "a part"))).component!;
    const first = must(ops.component.moveBodies({ bodies: ["Foreign"], component: part }, meta(ops, "in")));
    must(ops.retract(first.feature, meta(ops, "not that move")));
    must(ops.component.moveBodies({ bodies: ["Foreign"], component: part }, meta(ops, "in again")));
    const pasted = must(ops.component.pasteNew({ component: part, translate: [25, 0, 0] }, meta(ops, "a copy")));
    expect(pasted.frozen_bodies).toEqual(["Foreign"]);
    expectMovedCopy(ops, "Foreign", "Foreign (2)", [25, 0, 0]);
  });

  // Value: protects=upstream's mesh refusal ("Paste New of a reassigned mesh body is not supported yet") for a mesh body
  // moved into the component, and the PN4 refusals: a body changed outside the component after it came in, and one
  // moved in, out and in again; each lands nothing and adds no asset; fails_when=a mesh body is written as STEP, or a
  // later outside change is silently dropped from the copy; why_new=PN3; seam=cadops pasteNewComponent; no_claim=the
  // frozen copy where an outside change happened (PN4).
  it("refuses a mesh body moved in, and bodies changed outside after they came in", () => {
    const tryPaste = (ops: PilotCadOps, component: string) => {
      const rev = ops.getState().revision;
      const assets = ops.assetNames();
      const why = refused(ops.component.pasteNew({ component, translate: [0, 40, 0] }, meta(ops, "a copy")), "BadParams");
      expect(ops.getState().revision).toBe(rev);
      expect(ops.assetNames()).toEqual(assets);
      return why.what;
    };

    const m = new PilotCadOps(kernel, solver);
    const c = (i: number): number[] => [i & 1 ? 10 : 0, i & 2 ? 10 : 0, i & 4 ? 10 : 0];
    const positions: number[] = [];
    for (const [a, b, cc, d] of [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]]) positions.push(...c(a!), ...c(b!), ...c(cc!), ...c(a!), ...c(cc!), ...c(d!));
    const stl = stlBinary([weldMesh(positions, Array.from({ length: positions.length / 3 }, (_, i) => i), 0)], "Cube").bytes;
    const asset = must(m.addAsset(stl)).asset;
    must(m.execute("file.insert_mesh", { path: asset, name: "Mesh", units: "mm", gap: 0 }, meta(m, "a mesh")));
    const part = must(m.component.fromBodies({ bodies: ["Mesh"] }, meta(m, "a part of the mesh"))).components![0]!.component;
    expect(tryPaste(m, part)).toMatch(/Paste New of a reassigned mesh body is not supported yet: Mesh/);

    const o = new PilotCadOps(kernel, solver);
    const ex = box(o, "Block");
    const p2 = must(o.component.fromBodies({ bodies: ["Block"] }, meta(o, "a part"))).components![0]!.component;
    must(o.component.activate({ component: "root" }, meta(o, "the root")));
    must(o.solid.fillet({ edges: [{ step: ex.feature, role: CORNER }], radius: 1 }, meta(o, "round it from the root")));
    expect(tryPaste(o, p2)).toMatch(/body Block was changed outside Block by Fillet1 after step \S+ moved it in: .*PN4/);

    const t = new PilotCadOps(kernel, solver);
    box(t, "Block");
    const p3 = must(t.component.create({ name: "Part", parent: "root", activate: false }, meta(t, "a part"))).component!;
    must(t.component.moveBodies({ bodies: ["Block"], component: p3 }, meta(t, "in")));
    must(t.component.moveBodies({ bodies: ["Block"], component: "root" }, meta(t, "out")));
    must(t.component.moveBodies({ bodies: ["Block"], component: p3 }, meta(t, "in again")));
    expect(tryPaste(t, p3)).toMatch(/body Block was made outside Part \(by Extrude1\) and moved in or out of it 3 times: .*PN4/);
  });
});
