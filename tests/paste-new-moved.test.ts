// Paste New of moved work, step PN2 ("Paste New of moved work, as upstream" in
// docs/plans/2026-11-18-extensions-mesh-assemblies.md, decision 68): upstream's component_clone.rs and
// component_clone_external.rs at b01cd9515700. Each copied step lands where it stands now (a component.move_features
// leaves no step in the copy), a move of bodies between two components of the copy is copied with both ends in it, a
// body made in the copy and moved out is removed in the copy where it left ("<body> External Remove") or at the copy's
// end ("Assigned-out bodies"), a copy that would change or remove a body outside it is refused whole, and the reply
// lists what the copy still uses outside (`notices`, code retains_external) and `frozen_bodies`. Step PN3: a body made
// outside the copied tree and moved into it is copied as frozen geometry, a STEP snapshot imported as "<body> Base",
// the copied steps' references to its faces, edges and corners given the snapshot's. Step PN4: a step outside that
// changed a body of the copy is frozen where it happened ("<body> External Update", a new "<body> Base"), an outside
// removal or a move out removes the copy's body there ("<body> External Remove"), a body that comes back is frozen again,
// and the copied steps before a body's last outside change are folded into its snapshot (upstream's notice). Step PN5:
// an outside step upstream classifies is brought into the copy as its own step instead, moved by the frame change
// between the components, its helper sketches with it; a copy that does not build with them is made again with them
// frozen; a copied profile frame is taken again where its sketch was brought, and a copied placement path is re-rooted.

import { describe, expect, it } from "vitest";
import { parseLog, serializeLog } from "../src/log/file.js";
import type { Entry } from "../src/log/document.js";
import { AssetStore } from "../src/ops/assets.js";
import { loadableCommands, loadedParamsError, PilotCadOps, type OpResult } from "../src/ops/cadops.js";
import type { ComponentPropertiesResult } from "../src/ops/commands/component.properties.js";
import { stlBinary } from "../src/ops/stl.js";
import { weldMesh } from "../src/mesh/trimesh.js";
import type { Body } from "../src/kernel/types.js";
import { bodyDiffers, copiedFeatureFailed, copyCheckWork, COPY_CHECK_WORK, probeMesh, probesMatch, probeTolerance, type CopyReads } from "../src/ops/copycheck.js";
import type { ReplayState } from "../src/ops/replay.js";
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
  const compName = (c: string | undefined) => (c === undefined || c === "root" ? "root" : s.components!.find((x) => x.id === c)!.name);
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

  // Value: protects=upstream's freeze of a body that comes back (cc 1104-1153): a body made in the component that left it
  // and came back is copied, removed where it left ("<body> External Remove") and frozen again where it came back
  // ("<body> Base", a STEP snapshot of it as it stood there), so the copy holds it once, as the original does; undo,
  // redo and a cold replay agree; fails_when=the copy keeps the body twice, or lands without it, or the copied
  // extrude is left to rebuild it; why_new=PN4 (PN2 refused this); seam=cadops pasteNewComponent plan, pastenew.ts
  // bodyChangesOf; no_claim=the frozen copy's editability (it is an import, as upstream's).
  it("copies a body that left the component and came back, frozen where it came back", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.component.create({ name: "Bracket" }, meta(ops, "a bracket")));
    box(ops, "Block");
    must(ops.component.create({ name: "Holder", parent: "root" }, meta(ops, "a holder")));
    must(ops.component.moveBodies({ bodies: ["Block"], component: "Holder" }, meta(ops, "out")));
    must(ops.component.moveBodies({ bodies: ["Block"], component: "Bracket" }, meta(ops, "back")));
    const before = bodies(ops);
    const n = ops.entries().length;
    const pasted = must(ops.component.pasteNew({ component: "Bracket", translate: [0, 40, 0] }, meta(ops, "a copy")));
    expect(pasted.frozen_bodies).toEqual(["Block"]);
    expect(landed(ops, n).filter((e) => e[0] !== "sketch.rectangle.two_point" && !e[0].startsWith("sketch."))).toEqual([
      ["component.create", "a copy (component.create)", undefined],
      ["solid.extrude", "a copy (solid.extrude)", pasted.component],
      ["solid.remove", "Block External Remove", pasted.component],
      ["file.import_body", "Block Base", pasted.component],
      ["component.rename", "a copy", pasted.component],
    ]);
    expect(bodies(ops)).toEqual([...before, ["Block (2)", "Bracket (copy)", 1000]]);
    expectMovedCopy(ops, "Block", "Block (2)", [0, 40, 0]);
    expect(bodies(reopen(ops))).toEqual(bodies(ops));
    must(ops.edit.undo(meta(ops, "no copy")));
    expect(bodies(ops)).toEqual(before);
    must(ops.edit.redo(meta(ops, "the copy again")));
    expectMovedCopy(ops, "Block", "Block (2)", [0, 40, 0]);
  });

  // Value: protects=a move logged without the makers it moved (as older logs hold) is followed through replay's history
  // of the body (ReplayState.history), so the copy removes its body where it left ("<body> External Remove", upstream's
  // removal at the transfer's place, cc 1083) rather than at the copy's end; fails_when=the copy keeps a body the
  // original component no longer has, or the move goes unseen; why_new=PN4 (PN2 removed it at the end as "Assigned-out
  // bodies", which stays for a body outside for any other reason, cc 1507); seam=pastenew.ts bodyChangesOf;
  // no_claim=which old logs hold such moves.
  it("follows a move logged without its makers and removes the body where it left", () => {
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
    const removes = landed(ops, n).filter((e) => e[0] === "solid.remove");
    expect(removes).toEqual([["solid.remove", "Block External Remove", pasted.component]]);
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

  // Value: protects=upstream's mesh refusals: a mesh body moved into the component ("Paste New of a reassigned mesh
  // body is not supported yet", the base) and one made in it that left and came back ("Paste New of a mesh body
  // modified outside the component is not supported yet", upstream's
  // paste_new_refuses_mesh_body_modified_outside_component_clearly); each lands nothing and adds no asset;
  // fails_when=a mesh body is written as STEP; why_new=PN3, PN4; seam=cadops pasteNewComponent; no_claim=a mesh a step
  // outside changed in the component (NuoCAD has no step that changes a mesh's shape yet).
  it("refuses a mesh body moved in, or one that left and came back", () => {
    const tryPaste = (ops: PilotCadOps, component: string) => {
      const rev = ops.getState().revision;
      const assets = ops.assetNames();
      const why = refused(ops.component.pasteNew({ component, translate: [0, 40, 0] }, meta(ops, "a copy")), "BadParams");
      expect(ops.getState().revision).toBe(rev);
      expect(ops.assetNames()).toEqual(assets);
      return why.what;
    };
    const c = (i: number): number[] => [i & 1 ? 10 : 0, i & 2 ? 10 : 0, i & 4 ? 10 : 0];
    const positions: number[] = [];
    for (const [a, b, cc, d] of [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]]) positions.push(...c(a!), ...c(b!), ...c(cc!), ...c(a!), ...c(cc!), ...c(d!));
    const stl = stlBinary([weldMesh(positions, Array.from({ length: positions.length / 3 }, (_, i) => i), 0)], "Cube").bytes;

    const m = new PilotCadOps(kernel, solver);
    must(m.execute("file.insert_mesh", { path: must(m.addAsset(stl)).asset, name: "Mesh", units: "mm", gap: 0 }, meta(m, "a mesh")));
    const part = must(m.component.fromBodies({ bodies: ["Mesh"] }, meta(m, "a part of the mesh"))).components![0]!.component;
    expect(tryPaste(m, part)).toMatch(/Paste New of a reassigned mesh body is not supported yet: Mesh/);

    const t = new PilotCadOps(kernel, solver);
    const p = must(t.component.create({ name: "Part" }, meta(t, "a part"))).component!;
    must(t.execute("file.insert_mesh", { path: must(t.addAsset(stl)).asset, name: "X", units: "mm", gap: 0 }, meta(t, "a mesh in the part")));
    box(t, "Solid", 20);
    must(t.component.activate({ component: "root" }, meta(t, "the root")));
    must(t.component.moveBodies({ bodies: ["X"], component: "root" }, meta(t, "the mesh out")));
    must(t.component.moveBodies({ bodies: ["X"], component: p }, meta(t, "the mesh back")));
    expect(tryPaste(t, p)).toMatch(/mesh body modified outside the component.*: X/);
  });
});

/** Notices of the paste by code. */
const noticesOf = (r: OpResult, code: string) => (r.notices ?? []).filter((n) => n.code === code).map((n) => n.what);

/** The volume of a 40 (`length`) × 30 × 5 plate with `edges` of its long top edges rounded by `radius`, a through hole
 *  of `hole` diameter and a boss of radius `boss` and height 5 on it. */
const plateVolume = ({ length = 40, radius = 0, edges = 1, hole = 0, boss = 0, bossH = 5 }: { length?: number; radius?: number; edges?: number; hole?: number; boss?: number; bossH?: number }) =>
  length * 30 * 5 - edges * radius * radius * (1 - Math.PI / 4) * length - Math.PI * (hole / 2) ** 2 * 5 + Math.PI * boss * boss * bossH;

describe("Paste New of moved work (PN4): outside changes frozen where they happened", () => {
  // Value: protects=upstream's paste_new_drops_body_removed_by_external_feature: a body of the component that a step
  // outside removed is copied and removed in the copy at the removal's place, the removal brought into the copy as its
  // own step (upstream classifies Remove: step PN5), so the copy holds what the component holds; undo, redo and a cold
  // replay agree; fails_when=the copy keeps the removed body, or its removal lands outside the copy; why_new=PN4, PN5;
  // seam=pastenew.ts bringPlan, cadops pasteNewComponent plan; no_claim=none.
  it("removes in the copy a body a step outside removed", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.component.create({ name: "Part" }, meta(ops, "a part")));
    box(ops, "Keep");
    box(ops, "Drop", 20, 5);
    must(ops.component.activate({ component: "root" }, meta(ops, "the root")));
    must(ops.solid.remove({ bodies: ["Drop"] }, meta(ops, "no drop")));
    const before = bodies(ops);
    const n = ops.entries().length;
    const pasted = must(ops.component.pasteNew({ component: "Part", translate: [30, 0, 0] }, meta(ops, "a copy")));
    expect(pasted.frozen_bodies).toEqual([]);
    expect(landed(ops, n).filter((e) => e[0] === "solid.remove")).toEqual([["solid.remove", "a copy (solid.remove)", pasted.component]]);
    // Drop keeps its name while it is removed (no new body may take it), so the copy's gets another.
    expect(stepIn(ops, "solid.remove", pasted.component!).params).toEqual({ bodies: ["Drop (2)"] });
    expect(bodies(ops)).toEqual([...before, ["Keep (2)", "Part (copy)", 1000]]);
    expect(bodies(reopen(ops))).toEqual(bodies(ops));
    must(ops.edit.undo(meta(ops, "no copy")));
    expect(bodies(ops)).toEqual(before);
    must(ops.edit.redo(meta(ops, "the copy again")));
    expect(bodies(ops)).toEqual([...before, ["Keep (2)", "Part (copy)", 1000]]);
  });

  // Value: protects=upstream's paste_new_handles_transferred_body_removed_externally: a body moved into the component
  // (its base snapshot) and removed later by a step outside is frozen where it came in and removed in the copy where it
  // was removed (the removal brought in, PN5); the copy holds the component's own body only; undo, redo and a cold
  // replay agree; fails_when=the removed body is left in the copy, or the paste is refused; why_new=PN4;
  // seam=cadops pasteNewComponent;
  // no_claim=Paste from Design (another design), not ported.
  it("freezes a body moved in and removes it where a step outside removed it", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, "Body1");
    const plate = must(ops.component.fromBodies({ bodies: ["Body1"] }, meta(ops, "a plate of it"))).components![0]!.component;
    must(ops.component.activate({ component: plate }, meta(ops, "in the plate")));
    box(ops, "Body2", 20);
    must(ops.component.activate({ component: "root" }, meta(ops, "the root")));
    must(ops.solid.remove({ bodies: ["Body1"] }, meta(ops, "no body1")));
    const before = bodies(ops);
    const n = ops.entries().length;
    const pasted = must(ops.component.pasteNew({ component: plate, translate: [40, 0, 0] }, meta(ops, "a copy")));
    expect(pasted.frozen_bodies).toEqual(["Body1"]);
    const made = landed(ops, n).filter((e) => !e[0].startsWith("sketch."));
    expect(made).toEqual([
      ["component.create", "a copy (component.create)", undefined],
      ["file.import_body", "Body1 Base", pasted.component],
      ["solid.extrude", "a copy (solid.extrude)", pasted.component],
      ["solid.remove", "a copy (solid.remove)", pasted.component],
      ["component.rename", "a copy", pasted.component],
    ]);
    expect(bodies(ops)).toEqual([...before, ["Body2 (2)", "Body1 (copy)", 1000]]);
    expect(bodies(reopen(ops))).toEqual(bodies(ops));
    must(ops.edit.undo(meta(ops, "no copy")));
    expect(bodies(ops)).toEqual(before);
    must(ops.edit.redo(meta(ops, "the copy again")));
    expect(bodies(ops)).toEqual([...before, ["Body2 (2)", "Body1 (copy)", 1000]]);
  });

  // Value: protects=upstream's paste_new_handles_owned_body_departed_and_removed_externally: a body made in the
  // component, moved out and removed outside, is removed in the copy where it left, and the removal outside changes
  // nothing more in the copy; fails_when=the copy removes it twice (the second removal fails) or keeps it;
  // why_new=PN4; seam=pastenew.ts bodyChangesOf (a body outside the tree is not followed); no_claim=none.
  it("removes a body where it left, not again where it was removed outside", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.component.create({ name: "Plate" }, meta(ops, "a plate")));
    box(ops, "Body1");
    box(ops, "Body2", 20);
    must(ops.component.activate({ component: "root" }, meta(ops, "the root")));
    must(ops.component.moveBodies({ bodies: ["Body1"], component: "root" }, meta(ops, "body1 out")));
    must(ops.solid.remove({ bodies: ["Body1"] }, meta(ops, "no body1")));
    const before = bodies(ops);
    const n = ops.entries().length;
    const pasted = must(ops.component.pasteNew({ component: "Plate", translate: [40, 0, 0] }, meta(ops, "a copy")));
    expect(landed(ops, n).filter((e) => e[0] === "solid.remove")).toEqual([["solid.remove", "Body1 External Remove", pasted.component]]);
    expect(bodies(ops)).toEqual([...before, ["Body2 (2)", "Plate (copy)", 1000]]);
    expect(bodies(reopen(ops))).toEqual(bodies(ops));
    must(ops.edit.undo(meta(ops, "no copy")));
    expect(bodies(ops)).toEqual(before);
    must(ops.edit.redo(meta(ops, "the copy again")));
    expect(bodies(ops).length).toBe(before.length + 1);
  });

  // Value: protects=upstream's paste_new_keeps_reentry_after_external_departure_and_move, with an outside fillet while
  // the body is out for upstream's solid.move: a body (made in the part, or moved into it) that left,
  // was changed outside, came back, and then had a hole made from outside is removed where it left, frozen where it
  // came back, and the hole is brought in after it as the copy's own step (PN5), whose diameter amends the copy alone;
  // the copy measures as the original moved by the paste; undo, redo and a cold replay agree; fails_when=the copy
  // lacks the fillet or the hole, holds the body twice, or follows the original's later changes; why_new=PN4, PN5;
  // seam=pastenew.ts bodyChangesOf, bringPlan; no_claim=none.
  it("copies a body that left, changed outside, came back and was changed again", () => {
    for (const reassigned of [false, true]) {
      const ops = new PilotCadOps(kernel, solver);
      let part: string;
      let ex: OpResult;
      if (reassigned) {
        ex = box(ops, "Body1", 0, 20);
        part = must(ops.component.fromBodies({ bodies: ["Body1"] }, meta(ops, "a part of it"))).components![0]!.component;
      } else {
        part = must(ops.component.create({ name: "Body1" }, meta(ops, "a part"))).component!;
        ex = box(ops, "Body1", 0, 20);
      }
      must(ops.component.activate({ component: "root" }, meta(ops, "the root")));
      must(ops.component.moveBodies({ bodies: ["Body1"], component: "root" }, meta(ops, "out")));
      must(ops.solid.fillet({ edges: [{ step: ex.feature, role: CORNER }], radius: 2 }, meta(ops, "rounded while out")));
      must(ops.component.moveBodies({ bodies: ["Body1"], component: part }, meta(ops, "back")));
      must(ops.solid.hole({ position: [5, 5, 20], diameter: 4, targets: ["Body1"] }, meta(ops, "a hole from outside")));
      const volume = 10 * 10 * 20 - 4 * (1 - Math.PI / 4) * 20 - Math.PI * 4 * 20;
      expectClose(world(ops, "Body1").volume_mm3!, volume, 1e-6);
      const before = bodies(ops);
      const n = ops.entries().length;
      const pasted = must(ops.component.pasteNew({ component: part, translate: [0, 80, 0] }, meta(ops, "a copy")));
      expect(pasted.frozen_bodies).toEqual(["Body1"]);
      expect(landed(ops, n).filter((e) => !e[0].startsWith("sketch.")).map((e) => [e[0], e[1]])).toEqual([
        ["component.create", "a copy (component.create)"],
        reassigned ? ["file.import_body", "Body1 Base"] : ["solid.extrude", "a copy (solid.extrude)"],
        ["solid.remove", "Body1 External Remove"],
        ["file.import_body", "Body1 Base"],
        ["solid.hole", "a copy (solid.hole)"],
        ["component.rename", "a copy"],
      ]);
      expect(noticesOf(pasted, "folded")).toEqual([]);
      expectMovedCopy(ops, "Body1", "Body1 (2)", [0, 80, 0]);
      expectClose(world(ops, "Body1 (2)").bbox.min[2], 0, 1e-9);
      expectClose(world(ops, "Body1 (2)").bbox.max[2], 20, 1e-9);
      // The copy is independent: a taller original leaves it, and the copy's hole amends the copy alone.
      must(ops.amend(ex.feature, { distance: 30 }, meta(ops, "a taller original")));
      expectClose(world(ops, "Body1 (2)").volume_mm3!, volume, 1e-6);
      must(ops.amend(stepIn(ops, "solid.hole", pasted.component!).stepId, { diameter: 6 }, meta(ops, "a wider hole in the copy")));
      expectClose(world(ops, "Body1 (2)").volume_mm3!, volume + Math.PI * 4 * 20 - Math.PI * 9 * 20, 1e-6);
      expect(bodies(reopen(ops))).toEqual(bodies(ops));
      must(ops.edit.undo(meta(ops, "not wider")));
      must(ops.edit.undo(meta(ops, "not taller")));
      must(ops.edit.undo(meta(ops, "no copy")));
      expect(bodies(ops)).toEqual(before);
      must(ops.edit.redo(meta(ops, "the copy again")));
      expectMovedCopy(ops, "Body1", "Body1 (2)", [0, 80, 0]);
    }
  });

  // Value: protects=upstream's paste_new_folds_earlier_features_with_notice_when_external_combine_uses_outside_tool: a
  // cut outside the part by a tool body outside it freezes the plate there; the plate's extrude, its sketch and the
  // fillet before the cut are left out of the copy (no dead steps), upstream's notice says so, and the steps after the
  // cut (a fillet on an edge the extrude named, a sketch on its top, a boss joined on it) are rebound onto the snapshot,
  // build the same and edit the copy on their own; undo, redo and a cold replay agree; fails_when=the copy lands the
  // folded steps, the later steps still name the original's extrude, or an amend of the copy changes the original;
  // why_new=PN4 (folding); seam=pastenew.ts foldPlan, rebindRefs; no_claim=a chamfer (a second fillet stands for
  // upstream's; the chamfer brought from outside is tested below).
  it("folds the steps before an outside cut into the snapshot and rebinds the later ones", () => {
    const ops = new PilotCadOps(kernel, solver);
    const part = must(ops.component.create({ name: "PlatePart" }, meta(ops, "a plate part"))).component!;
    const p = plate(ops);
    must(ops.solid.fillet({ edges: [{ step: p.feature, role: "side:l1|top" }], radius: 2 }, meta(ops, "the front edge rounded")));
    must(ops.component.activate({ component: "root" }, meta(ops, "the root")));
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "the cutter's outline")));
    must(ops.sketch.circleCenter({ center: [20, 15], radius: 5 }, meta(ops, "a circle")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 5, name: "Cutter" }, meta(ops, "the cutter")));
    must(ops.solid.combine({ target: "Plate", tools: ["Cutter"], operation: "cut" }, meta(ops, "the plate cut by the cutter")));
    must(ops.component.activate({ component: part }, meta(ops, "back in the part")));
    const later = must(ops.solid.fillet({ edges: [{ step: p.feature, role: "side:l3|top" }], radius: 1 }, meta(ops, "the back edge rounded")));
    must(ops.sketch.create({ plane: { face: { step: p.feature, role: "top" } } }, meta(ops, "on the plate's top")));
    must(ops.sketch.circleCenter({ center: [32, 15], radius: 3 }, meta(ops, "the boss")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const join = must(ops.solid.extrude({ distance: 5, operation: "join" }, meta(ops, "the boss joined")));
    const volume = (back: number, h: number) => 40 * 30 * 5 - 4 * (1 - Math.PI / 4) * 40 - back * back * (1 - Math.PI / 4) * 40 - Math.PI * 25 * 5 + Math.PI * 9 * h;
    expectClose(world(ops, "Plate").volume_mm3!, volume(1, 5), 1e-6);
    const before = bodies(ops);
    const n = ops.entries().length;
    const pasted = must(ops.component.pasteNew({ component: part, translate: [80, 0, 0] }, meta(ops, "a copy")));
    expect(pasted.frozen_bodies).toEqual(["Plate"]);
    expect(noticesOf(pasted, "folded")).toEqual(["Plate copied as it was after Combine1: its earlier features were folded into the copy"]);
    expect(pasted.notices!.find((x) => x.code === "folded")!.entities).toEqual([stepIn(ops, "file.import_body", pasted.component!).stepId, ops.getState().steps.find((s) => s.command === "solid.combine")!.stepId]);
    expect(retained(pasted)).toEqual([]);
    const made = landed(ops, n);
    expect(made.map((e) => e[0])).toEqual(["component.create", "file.import_body", "solid.fillet", "sketch.create", "sketch.circle.center", "sketch.finish", "solid.extrude", "component.rename"]);
    const base = stepIn(ops, "file.import_body", pasted.component!);
    expect(stepIn(ops, "solid.fillet", pasted.component!).params["edges"]).toEqual([{ step: base.stepId, role: expect.stringMatching(/^f\d+\|f\d+$/) }]);
    expect(stepIn(ops, "sketch.create", pasted.component!).params["plane"]).toEqual({ face: { step: base.stepId, role: expect.stringMatching(/^f\d+$/) } });
    expectMovedCopy(ops, "Plate", "Plate (2)", [80, 0, 0]);
    // The later steps edit the copy on their own.
    must(ops.amend(stepIn(ops, "solid.fillet", pasted.component!).stepId, { radius: 2 }, meta(ops, "a bigger back round on the copy")));
    must(ops.amend(stepIn(ops, "solid.extrude", pasted.component!).stepId, { distance: 3 }, meta(ops, "a lower boss on the copy")));
    expectClose(world(ops, "Plate (2)").volume_mm3!, volume(2, 3), 1e-6);
    expectClose(world(ops, "Plate").volume_mm3!, volume(1, 5), 1e-6);
    void later, void join;
    const cold = reopen(ops);
    expect(cold.getState().steps.every((s) => s.status === "ok" || s.status === "retracted")).toBe(true);
    expect(bodies(cold)).toEqual(bodies(ops));
    for (let k = 0; k < 3; k++) must(ops.edit.undo(meta(ops, "back")));
    expect(bodies(ops)).toEqual(before);
    must(ops.edit.redo(meta(ops, "the copy again")));
    expectMovedCopy(ops, "Plate", "Plate (2)", [80, 0, 0]);
  });

  // Value: protects=upstream's other fold notice: where the steps before an outside change (a cut by a tool outside,
  // which is not brought: upstream's Combine needs its tools in the tree) all stay (a combine there
  // also meets a body with no outside change, so it and the history it reads are needed), the copy rebuilds them,
  // removes its body where the change happened ("<body> External Update") and imports the snapshot, and says "its
  // earlier history was folded into a snapshot"; fails_when=the needed steps are dropped (the combine then fails), the
  // copy holds the body twice, or no notice is given; why_new=PN4; seam=pastenew.ts foldPlan (the needed loop),
  // cadops pasteNewComponent (External Update); no_claim=none.
  it("keeps the steps an outside change cannot fold and freezes the body after them", () => {
    const ops = new PilotCadOps(kernel, solver);
    const part = must(ops.component.create({ name: "Part" }, meta(ops, "a part"))).component!;
    const a = box(ops, "A");
    box(ops, "B", 5);
    must(ops.solid.combine({ target: "A", tools: ["B"] }, meta(ops, "B joined into A")));
    must(ops.component.activate({ component: "root" }, meta(ops, "the root")));
    box(ops, "T", 0, 2);
    must(ops.solid.combine({ target: "A", tools: ["T"], operation: "cut" }, meta(ops, "A cut by a tool outside")));
    void a;
    const n = ops.entries().length;
    const pasted = must(ops.component.pasteNew({ component: part, translate: [0, 30, 0] }, meta(ops, "a copy")));
    expect(pasted.frozen_bodies).toEqual(["A"]);
    expect(noticesOf(pasted, "folded")).toEqual(["A copied as it was after Combine2: its earlier history was folded into a snapshot"]);
    expect(landed(ops, n).filter((e) => !e[0].startsWith("sketch.")).map((e) => [e[0], e[1]])).toEqual([
      ["component.create", "a copy (component.create)"],
      ["solid.extrude", "a copy (solid.extrude)"],
      ["solid.extrude", "a copy (solid.extrude)"],
      ["solid.combine", "a copy (solid.combine)"],
      ["solid.remove", "A External Update"],
      ["file.import_body", "A Base"],
      ["component.rename", "a copy"],
    ]);
    expectMovedCopy(ops, "A", "A (2)", [0, 30, 0]);
    expect(ops.getState().steps.every((s) => s.status === "ok" || s.status === "retracted")).toBe(true);
    expect(bodies(reopen(ops))).toEqual(bodies(ops));
  });

  // Value: protects=a combine outside the part that consumes the part's body as a tool removes the copy's body there
  // ("<body> External Remove"), and the outside target is neither copied nor changed again; fails_when=the copy keeps the
  // consumed body, or the paste is refused as changing a source body; why_new=PN4 (NuoCAD's case of an outside removal);
  // seam=pastenew.ts bodyChangesOf (`remove`); no_claim=none.
  it("removes in the copy a part's body an outside combine consumed", () => {
    const ops = new PilotCadOps(kernel, solver);
    const part = must(ops.component.create({ name: "Part" }, meta(ops, "a part"))).component!;
    box(ops, "A");
    box(ops, "B", 20);
    must(ops.component.activate({ component: "root" }, meta(ops, "the root")));
    box(ops, "R", -10);
    must(ops.solid.combine({ target: "R", tools: ["A"] }, meta(ops, "A joined into R")));
    const before = bodies(ops);
    expect(before).toEqual([["B", "Part", 1000], ["R", "root", 2000]]);
    const n = ops.entries().length;
    const pasted = must(ops.component.pasteNew({ component: part, translate: [0, 30, 0] }, meta(ops, "a copy")));
    expect(landed(ops, n).filter((e) => e[0] === "solid.remove")).toEqual([["solid.remove", "A External Remove", pasted.component]]);
    expect(bodies(ops)).toEqual([["B", "Part", 1000], ["B (2)", "Part (copy)", 1000], ["R", "root", 2000]]);
    expect(bodies(reopen(ops))).toEqual(bodies(ops));
    must(ops.edit.undo(meta(ops, "no copy")));
    expect(bodies(ops)).toEqual(before);
  });

  // Value: protects=a later step whose reference to a folded step's face cannot be found on the snapshot (the kernel's
  // reads made to miss) refuses the paste clearly, naming the step and the face, and lands nothing and keeps no asset;
  // fails_when=the copy lands with the reference still naming the folded step, or a half copy stays; why_new=PN4 (a
  // dropped step gets no copy, so its readers must be rebound); seam=cadops pasteNewComponent, rebindRefs;
  // no_claim=none.
  it("refuses clearly when a folded step's face cannot be found on the snapshot", () => {
    const ops = new PilotCadOps(kernel, solver);
    const lid = must(ops.component.create({ name: "Lid" }, meta(ops, "a lid"))).component!;
    const p = plate(ops);
    must(ops.component.activate({ component: "root" }, meta(ops, "the root")));
    box(ops, "Cutter", 0, 5);
    must(ops.solid.combine({ target: "Plate", tools: ["Cutter"], operation: "cut" }, meta(ops, "a corner cut by a tool outside")));
    must(ops.component.activate({ component: lid }, meta(ops, "the lid")));
    must(ops.sketch.create({ plane: { face: { step: p.feature, role: "top" } } }, meta(ops, "on the plate's top")));
    must(ops.sketch.rectangleTwoPoint({ p0: [2, 2], p1: [8, 8] }, meta(ops, "a pad")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const replayer = (ops as unknown as { replayer: { facesAtPoint: unknown; faceNormal: unknown } }).replayer;
    replayer.facesAtPoint = () => [];
    replayer.faceNormal = () => null;
    const rev = ops.getState().revision;
    const why = refused(ops.component.pasteNew({ component: lid, translate: [0, -60, 0] }, meta(ops, "a second lid")), "BadParams");
    expect(why.what).toMatch(/cannot be copied onto the frozen copy: face top of Extrude1 is not on the copy's Plate/);
    expect(ops.getState().revision).toBe(rev);
    expect(ops.assetNames()).toEqual([]);
  });
});

/** The volume of the rotated part's 40 × 20 × 10 plate (`length` long) with a hole of `hole` diameter, a cut of radius
 *  3 and one of radius 2 through it. */
const rotatedVolume = (length: number, hole: number) => length * 20 * 10 - Math.PI * (hole / 2) ** 2 * 10 - Math.PI * 9 * 10 - Math.PI * 4 * 10;

/** A lid moved to [50, 0, 0] holding the plate, and a hole drilled from the root at the plate's (20, 15), the root's
 *  (70, 15). */
function movedLid(ops: PilotCadOps): { lid: string; plate: OpResult; hole: OpResult } {
  const lid = must(ops.component.create({ name: "Lid" }, meta(ops, "a lid"))).component!;
  const p = plate(ops);
  must(ops.occurrence.move({ occurrence: "Lid:1", translate: [50, 0, 0], move_grounded: true }, meta(ops, "the lid to the right")));
  must(ops.component.activate({ component: "root" }, meta(ops, "the root")));
  const hole = must(ops.solid.hole({ position: [70, 15, 5], diameter: 4, targets: ["Plate"] }, meta(ops, "a hole from outside")));
  return { lid, plate: p, hole };
}

describe("Paste New of moved work (PN5): outside changes brought into the copy", () => {
  // Value: protects=upstream's paste_new_and_move_copy_keep_external_hole_on_reassigned_component,
  // paste_new_keeps_later_owned_fillet_editable_after_external_cut and paste_new_keeps_external_hole_and_move_on_owned_component_body
  // (frozen_bodies and notices both [] for the plate made in the lid): a hole drilled from the root into the lid's plate
  // is brought into the copy as the copy's own hole, in the lid's copy, so the copy's hole diameter, its fillet after the
  // hole and (for the plate made in the lid) the plate's length amend on the copy alone; a plate moved into the lid is
  // still its frozen base, with the hole on it; undo, redo and a cold replay agree; fails_when=the hole is frozen into a
  // snapshot (PN4), lands in the root, still names the original's plate, or an amend of the copy changes the original;
  // why_new=PN5; seam=pastenew.ts bringPlan, cadops pasteNewComponent; no_claim=upstream's solid.move.
  it("brings a hole made from outside into the copy as its own step", () => {
    for (const reassigned of [true, false]) {
      const ops = new PilotCadOps(kernel, solver);
      let lid: string;
      let p: OpResult;
      if (reassigned) {
        p = plate(ops);
        lid = must(ops.component.fromBodies({ bodies: ["Plate"] }, meta(ops, "a lid of it"))).components![0]!.component;
      } else {
        lid = must(ops.component.create({ name: "Lid" }, meta(ops, "a lid"))).component!;
        p = plate(ops);
      }
      must(ops.component.activate({ component: "root" }, meta(ops, "the root")));
      must(ops.solid.hole({ position: [20, 15, 5], diameter: 4, targets: ["Plate"] }, meta(ops, "a hole from outside")));
      must(ops.component.activate({ component: lid }, meta(ops, "the lid")));
      must(ops.solid.fillet({ edges: [{ step: p.feature, role: "side:l1|top" }], radius: 2 }, meta(ops, "the front edge rounded")));
      expectClose(world(ops, "Plate").volume_mm3!, plateVolume({ radius: 2, hole: 4 }), 1e-6);
      const before = bodies(ops);
      const n = ops.entries().length;
      const pasted = must(ops.component.pasteNew({ component: lid, translate: [0, -60, 0] }, meta(ops, "a second lid")));
      expect(pasted.frozen_bodies).toEqual(reassigned ? ["Plate"] : []);
      expect(pasted.notices ?? []).toEqual([]);
      const copy = pasted.component!;
      expect(landed(ops, n).map((e) => [e[0], e[2]])).toEqual([
        ["component.create", undefined],
        ...(reassigned ? [["file.import_body", copy]] : [["sketch.create", copy], ["sketch.rectangle.two_point", copy], ["sketch.finish", copy], ["solid.extrude", copy]]),
        ["solid.hole", copy],
        ["solid.fillet", copy],
        ["component.rename", copy],
      ]);
      const hole = stepIn(ops, "solid.hole", copy);
      expect(hole.params).toEqual({ position: [20, 15, 5], diameter: 4, targets: ["Plate (2)"] });
      const holder = reassigned ? stepIn(ops, "file.import_body", copy).stepId : stepIn(ops, "solid.extrude", copy).stepId;
      expect(hole.decided).toEqual({ targets: [holder] });
      expectMovedCopy(ops, "Plate", "Plate (2)", [0, -60, 0]);
      // Each of the copy's steps amends the copy alone.
      must(ops.amend(stepIn(ops, "solid.fillet", copy).stepId, { radius: 1 }, meta(ops, "a smaller round on the copy")));
      expectClose(world(ops, "Plate (2)").volume_mm3!, plateVolume({ radius: 1, hole: 4 }), 1e-6);
      must(ops.amend(hole.stepId, { diameter: 6 }, meta(ops, "a wider hole in the copy")));
      expectClose(world(ops, "Plate (2)").volume_mm3!, plateVolume({ radius: 1, hole: 6 }), 1e-6);
      let amends = 2;
      if (!reassigned) {
        must(ops.amend(stepIn(ops, "sketch.rectangle.two_point", copy).stepId, { p1: [50, 30] }, meta(ops, "a longer plate in the copy")));
        expectClose(world(ops, "Plate (2)").volume_mm3!, plateVolume({ length: 50, radius: 1, hole: 6 }), 1e-6);
        amends++;
      }
      expectClose(world(ops, "Plate").volume_mm3!, plateVolume({ radius: 2, hole: 4 }), 1e-6);
      const cold = reopen(ops);
      expect(cold.getState().steps.every((s) => s.status === "ok" || s.status === "retracted")).toBe(true);
      expect(bodies(cold)).toEqual(bodies(ops));
      for (let k = 0; k <= amends; k++) must(ops.edit.undo(meta(ops, "back")));
      expect(bodies(ops)).toEqual(before);
      must(ops.edit.redo(meta(ops, "the copy again")));
      expectMovedCopy(ops, "Plate", "Plate (2)", [0, -60, 0]);
    }
  });

  // Value: protects=upstream's frame change (frame_delta, cce 218): a hole drilled from the root into a lid moved to
  // [50, 0, 0] is brought into the lid's copy at the lid's own (20, 15, 5), where the root's (70, 15, 5) stands in the
  // lid, so the copy drills where the original did and amends there; with the lid placed twice the change is refused, as
  // upstream, and the hole is frozen into the copy's snapshot instead (PN4's fold, its notice); fails_when=the brought
  // hole keeps the root's coordinates (it then misses the plate), or the twice-placed lid's hole is brought; why_new=PN5;
  // seam=cadops pasteNewComponent frameDelta, broughtStep; no_claim=a rotated lid (the next test).
  it("brings a hole across placed components moved by the frame change, and freezes it for a lid placed twice", () => {
    for (const twice of [false, true]) {
      const ops = new PilotCadOps(kernel, solver);
      const { lid, hole } = movedLid(ops);
      if (twice) must(ops.occurrence.copy({ component: lid, translate: [0, 100, 0] }, meta(ops, "a second lid")));
      expectClose(world(ops, "Plate").volume_mm3!, plateVolume({ hole: 4 }), 1e-6);
      const n = ops.entries().length;
      const pasted = must(ops.component.pasteNew({ occurrence: "Lid:1", translate: [0, 60, 0] }, meta(ops, "a copy")));
      const copy = pasted.component!;
      expectMovedCopy(ops, "Plate", "Plate (2)", [0, 60, 0]);
      if (twice) {
        expect(pasted.frozen_bodies).toEqual(["Plate"]);
        expect(noticesOf(pasted, "folded")).toEqual(["Plate copied as it was after Hole1: its earlier features were folded into the copy"]);
        expect(landed(ops, n).map((e) => e[0])).toEqual(["component.create", "file.import_body", "component.rename"]);
        continue;
      }
      expect(pasted.frozen_bodies).toEqual([]);
      expect(pasted.notices ?? []).toEqual([]);
      const brought = stepIn(ops, "solid.hole", copy);
      expect(brought.params["position"]).toEqual([20, 15, 5]);
      must(ops.amend(brought.stepId, { diameter: 6 }, meta(ops, "a wider hole in the copy")));
      expectClose(world(ops, "Plate (2)").volume_mm3!, plateVolume({ hole: 6 }), 1e-6);
      expectClose(world(ops, "Plate").volume_mm3!, plateVolume({ hole: 4 }), 1e-6);
      void hole;
      expect(bodies(reopen(ops))).toEqual(bodies(ops));
    }
  });

  // A sketch keeps where a construction plane of another component stands, as it keeps a face's: the copy's sketch has
  // that place moved by the frame change. Kept as it was, the copy does not build and the plate is frozen instead, in the
  // same shape, so the check is `frozen_bodies` and the placement, not the measures alone.
  it("brings a cut whose sketch lies on a construction plane of the part", () => {
    const ops = new PilotCadOps(kernel, solver);
    const part = must(ops.component.create({ name: "Part" }, meta(ops, "a part"))).component!;
    plate(ops);
    must(ops.component.create({ name: "Guide", parent: part, transform: [1, 0, 0, 10, 0, 1, 0, 5, 0, 0, 1, 0] }, meta(ops, "a guide in it")));
    const shelf = must(ops.execute("construct.plane.offset", { base: "XY", offset: 3, name: "Shelf" }, meta(ops, "a plane of the guide"))).feature;
    must(ops.component.activate({ component: "root" }, meta(ops, "the root")));
    must(ops.occurrence.move({ occurrence: "Part:1", translate: [50, 0, 0], move_grounded: true }, meta(ops, "the part to the right")));
    must(ops.component.create({ name: "Jig", parent: "root", transform: [1, 0, 0, 0, 0, 1, 0, 7, 0, 0, 1, 0] }, meta(ops, "a jig beside it")));
    const sketch = must(ops.sketch.create({ plane: shelf }, meta(ops, "on the guide's plane"))).feature;
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [10, 10] }, meta(ops, "the pocket")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.component.activate({ component: "root" }, meta(ops, "the root")));
    must(ops.solid.extrude({ sketch, distance: 10, operation: "cut", targets: ["Plate"] }, meta(ops, "cut from outside")));
    const n = ops.entries().length;
    const pasted = must(ops.component.pasteNew({ component: part, translate: [0, 100, 0] }, meta(ops, "a copy")));
    expect(pasted.frozen_bodies).toEqual([]);
    const brought = ops.entries().slice(n).map((r) => r.entry).find((e): e is Extract<Entry, { kind: "op" }> => e.kind === "op" && e.command === "sketch.create" && e.params["plane"] !== "XY")!;
    expectClose(brought.decided!["placement"] as number[], [1, 0, 0, 10, 0, 1, 0, 5, 0, 0, 1, 0]);
    expectMovedCopy(ops, "Plate", "Plate (2)", [0, 100, 0]);
    expect(bodies(reopen(ops))).toEqual(bodies(ops));
  });

  // Value: protects=upstream's paste_new_brings_external_edits_in_on_rotated_component_and_sketch_cut, without its
  // solid.move and with a cut from a root sketch for its cylinder: a part turned a quarter about Z and
  // moved, with a hole drilled from the root, a cut from a root sketch and a cut from a root sketch on a plane above it,
  // is copied with all three brought in as its own steps (their positions and their sketches' planes moved into the
  // part's frame), frozen_bodies and notices both []; the copy's plate length and hole diameter amend the copy alone;
  // undo, redo and a cold replay agree; fails_when=a brought step keeps the root's frame (it then misses the plate, or
  // cuts elsewhere), its sketch stays in the root, or the copy follows the original; why_new=PN5; seam=cadops
  // broughtStep (the explicit planes); no_claim=Paste from Design (not ported), solid.move.
  it("brings outside edits in on a rotated part and a root sketch's cut", () => {
    const ops = new PilotCadOps(kernel, solver);
    const part = must(ops.component.create({ name: "RotatedPart" }, meta(ops, "a part"))).component!;
    must(ops.occurrence.move({ occurrence: "RotatedPart:1", translate: [50, 0, 0], axis: [0, 0, 1], angle: 90, move_grounded: true }, meta(ops, "turned and moved")));
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "the plate's outline")));
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 20] }, meta(ops, "40 by 20")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 10, name: "Plate" }, meta(ops, "the plate")));
    must(ops.component.activate({ component: "root" }, meta(ops, "the root")));
    must(ops.solid.hole({ position: [40, 10, 10], diameter: 4, targets: ["Plate"] }, meta(ops, "a hole from the root")));
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a cutter's outline")));
    must(ops.sketch.circleCenter({ center: [40, 20], radius: 3 }, meta(ops, "a circle")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 10, operation: "cut", targets: ["Plate"] }, meta(ops, "cut from the root")));
    must(ops.sketch.create({ plane: { origin: [0, 0, 10], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "a plane on top")));
    must(ops.sketch.circleCenter({ center: [40, 30], radius: 2 }, meta(ops, "a circle")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 10, direction: "negative", operation: "cut", targets: ["Plate"] }, meta(ops, "cut down from the top")));
    expectClose(world(ops, "Plate").volume_mm3!, rotatedVolume(40, 4), 1e-6);
    const before = bodies(ops);
    const n = ops.entries().length;
    const pasted = must(ops.component.pasteNew({ component: part, translate: [0, 80, 0] }, meta(ops, "a copy")));
    expect(pasted.frozen_bodies).toEqual([]);
    expect(pasted.notices ?? []).toEqual([]);
    const copy = pasted.component!;
    expect(landed(ops, n).every((e) => e[0] === "component.create" || e[2] === copy)).toBe(true);
    expect(landed(ops, n).filter((e) => e[0].startsWith("solid.")).map((e) => e[0])).toEqual(["solid.extrude", "solid.hole", "solid.extrude", "solid.extrude"]);
    expectMovedCopy(ops, "Plate", "Plate (2)", [0, 80, 0]);
    expectClose(world(ops, "Plate (2)").bbox.min[2], 0, 1e-9);
    expectClose(world(ops, "Plate (2)").bbox.max[2], 10, 1e-9);
    must(ops.amend(stepIn(ops, "sketch.rectangle.two_point", copy).stepId, { p1: [50, 20] }, meta(ops, "a longer plate in the copy")));
    expectClose(world(ops, "Plate (2)").volume_mm3!, rotatedVolume(50, 4), 1e-6);
    must(ops.amend(stepIn(ops, "solid.hole", copy).stepId, { diameter: 6 }, meta(ops, "a wider hole in the copy")));
    expectClose(world(ops, "Plate (2)").volume_mm3!, rotatedVolume(50, 6), 1e-6);
    expectClose(world(ops, "Plate").volume_mm3!, rotatedVolume(40, 4), 1e-6);
    const cold = reopen(ops);
    expect(cold.getState().steps.every((s) => s.status === "ok" || s.status === "retracted")).toBe(true);
    expect(bodies(cold)).toEqual(bodies(ops));
    for (let k = 0; k < 3; k++) must(ops.edit.undo(meta(ops, "back")));
    expect(bodies(ops)).toEqual(before);
    must(ops.edit.redo(meta(ops, "the copy again")));
    expectMovedCopy(ops, "Plate", "Plate (2)", [0, 80, 0]);
  });

  // A square groove wound half a turn about the plate's edge at x 50, from 60° to 240° as the root sees it: the 150° past
  // 90° lie in the plate, and take the section's area times the arc its middle runs (Pappus), whatever the pitch. The
  // part stands a quarter turn about Z, so in the copy the same groove starts at 60 − 90 = −30° about (20, 0): with the
  // root's angle or base kept there, it would cut another volume.
  it("brings a coil's cut into the copy of a turned part with its start angle turned", () => {
    const ops = new PilotCadOps(kernel, solver);
    const part = must(ops.component.create({ name: "RotatedPart" }, meta(ops, "a part"))).component!;
    must(ops.occurrence.move({ occurrence: "RotatedPart:1", translate: [50, 0, 0], axis: [0, 0, 1], angle: 90, move_grounded: true }, meta(ops, "turned and moved")));
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "the plate's outline")));
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 20] }, meta(ops, "40 by 20")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 10, name: "Plate" }, meta(ops, "the plate")));
    must(ops.component.activate({ component: "root" }, meta(ops, "the root")));
    must(ops.solid.coil({ base: [50, 20, 4], diameter: 10, section: "square", section_size: 2, revolutions: 0.5, pitch: 4, start_angle: 60, operation: "cut", targets: ["Plate"] }, meta(ops, "a groove from the root")));
    const grooved = 40 * 20 * 10 - 2 * 2 * 5 * ((150 * Math.PI) / 180);
    expectClose(world(ops, "Plate").volume_mm3!, grooved, 1e-6);
    const pasted = must(ops.component.pasteNew({ component: part, translate: [0, 80, 0] }, meta(ops, "a copy")));
    const copy = pasted.component!;
    expectClose(world(ops, "Plate (2)").volume_mm3!, grooved, 1e-6);
    expect(pasted.frozen_bodies).toEqual([]);
    expectMovedCopy(ops, "Plate", "Plate (2)", [0, 80, 0]);
    const coil = stepIn(ops, "solid.coil", copy);
    expectClose(coil.params["base"] as number[], [20, 0, 4], 1e-9);
    expectClose(coil.params["axis"] as number[], [0, 0, 1], 1e-9);
    expectClose(coil.params["start_angle"] as number, -30, 1e-9);
    // A quarter turn less ends it at 150°: 60° of it are left in the copy's plate, and the original keeps its own.
    must(ops.amend(coil.stepId, { revolutions: 0.25 }, meta(ops, "a shorter groove in the copy")));
    expectClose(world(ops, "Plate (2)").volume_mm3!, 40 * 20 * 10 - 2 * 2 * 5 * (Math.PI / 3), 1e-6);
    expectClose(world(ops, "Plate").volume_mm3!, grooved, 1e-6);
  });

  // The same groove wound from a square drawn at 60° in the root: the sketch comes with it, so the copy has no start angle.
  it("brings a coil of a root sketch's profile with its sketch", () => {
    const ops = new PilotCadOps(kernel, solver);
    const part = must(ops.component.create({ name: "RotatedPart" }, meta(ops, "a part"))).component!;
    must(ops.occurrence.move({ occurrence: "RotatedPart:1", translate: [50, 0, 0], axis: [0, 0, 1], angle: 90, move_grounded: true }, meta(ops, "turned and moved")));
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "the plate's outline")));
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 20] }, meta(ops, "40 by 20")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 10, name: "Plate" }, meta(ops, "the plate")));
    must(ops.component.activate({ component: "root" }, meta(ops, "the root")));
    const at = Math.PI / 3;
    const sketch = must(ops.sketch.create({ plane: { origin: [50, 20, 4], x_dir: [Math.cos(at), Math.sin(at), 0], y_dir: [0, 0, 1] } }, meta(ops, "through the axis"))).feature;
    must(ops.sketch.rectangleTwoPoint({ p0: [4, -1], p1: [6, 1] }, meta(ops, "the groove's square")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.coil({ sketch, base: [50, 20, 4], revolutions: 0.5, pitch: 4, operation: "cut", targets: ["Plate"] }, meta(ops, "a groove from the root")));
    const grooved = 40 * 20 * 10 - 2 * 2 * 5 * ((150 * Math.PI) / 180);
    expectClose(world(ops, "Plate").volume_mm3!, grooved, 1e-6);
    const pasted = must(ops.component.pasteNew({ component: part, translate: [0, 80, 0] }, meta(ops, "a copy")));
    expect(pasted.frozen_bodies).toEqual([]);
    expectClose(world(ops, "Plate (2)").volume_mm3!, grooved, 1e-6);
    expectMovedCopy(ops, "Plate", "Plate (2)", [0, 80, 0]);
    const coil = stepIn(ops, "solid.coil", pasted.component!);
    expect(coil.params["start_angle"]).toBeUndefined();
    expect(coil.params["sketch"]).not.toBe(sketch);
    expectClose(coil.params["base"] as number[], [20, 0, 4], 1e-9);
    must(ops.amend(coil.stepId, { revolutions: 0.25 }, meta(ops, "a shorter groove in the copy")));
    expectClose(world(ops, "Plate (2)").volume_mm3!, 40 * 20 * 10 - 2 * 2 * 5 * (Math.PI / 3), 1e-6);
    expect(bodies(reopen(ops))).toEqual(bodies(ops));
  });

  // Value: protects=upstream's frozen retry (build_to_retried, cc 737-757): when the copy with a brought step does not
  // build (here the kernel's revolve, which shapes the brought hole's tool, made to fail for the copy's new hole), the
  // copy is made again with every brought step frozen, so the paste still lands, the plate frozen after the hole as PN4
  // does; fails_when=the paste is refused, or lands half a copy, when a brought step fails; why_new=PN5;
  // seam=cadops pasteNewComponent attempt; no_claim=which step failed (upstream's retry does not say either).
  it("makes the copy again with every brought step frozen when the copy does not build", () => {
    const ops = new PilotCadOps(kernel, solver);
    movedLid(ops);
    const replayer = (ops as unknown as { replayer: { kernel: typeof kernel } }).replayer;
    replayer.kernel = Object.create(kernel, { revolve: { value: () => { throw new Error("no revolve today"); } } }) as typeof kernel;
    let pasted: OpResult;
    try {
      pasted = must(ops.component.pasteNew({ component: "Lid", translate: [0, 60, 0] }, meta(ops, "a copy")));
    } finally {
      replayer.kernel = kernel;
    }
    expect(pasted.frozen_bodies).toEqual(["Plate"]);
    expect(stepIn(ops, "file.import_body", pasted.component!).intent).toBe("Plate Base");
    expect(ops.entries().some((r) => r.entry.kind === "op" && r.entry.command === "solid.hole" && r.entry.component === pasted.component)).toBe(false);
    expectMovedCopy(ops, "Plate", "Plate (2)", [0, 60, 0]);
    expect(ops.getState().steps.every((s) => s.status === "ok" || s.status === "retracted")).toBe(true);
    expect(bodies(reopen(ops))).toEqual(bodies(ops));
  });

  // Value: protects=upstream's rebase_owned_profile_frame (cce 910) and cc 1325-1331: a part's own extrude (in its Base)
  // of a root sketch records the frame it read the sketch through; when an outside cut from that sketch is brought into
  // the copy's lid, the sketch comes with it, and the copied extrude's frame is taken again against the lid, so the
  // copy's peg stands where the original's does in its own part (with the part moved off the origin); fails_when=the
  // copied extrude keeps the root's frame (the copy's peg then sits 20 mm lower), or the cut is frozen; why_new=PN5;
  // seam=cadops pasteProfileFrame, pastenew.ts rebasedProfileFrame; no_claim=a brought step's own recorded profile
  // frame (none of NuoCAD's root steps records one).
  it("takes a copied extrude's profile frame again where its sketch was brought", () => {
    const ops = new PilotCadOps(kernel, solver);
    const part = must(ops.component.create({ name: "Part" }, meta(ops, "a part"))).component!;
    must(ops.component.create({ name: "Lid", parent: part }, meta(ops, "a lid")));
    plate(ops);
    const base = must(ops.component.create({ name: "Base", parent: part }, meta(ops, "a base"))).component!;
    must(ops.occurrence.move({ occurrence: "Part:1", translate: [0, 0, 20], move_grounded: true }, meta(ops, "the part up")));
    must(ops.occurrence.move({ occurrence: "Base:1", translate: [0, 40, 0], move_grounded: true }, meta(ops, "the base aside")));
    must(ops.component.activate({ component: "root" }, meta(ops, "the root")));
    const sk = must(ops.sketch.create({ plane: { origin: [0, 0, 25], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "on the lid's top")));
    must(ops.sketch.circleCenter({ center: [20, 15], radius: 2 }, meta(ops, "a circle")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 5, direction: "negative", operation: "cut", targets: ["Plate"] }, meta(ops, "cut from the root")));
    must(ops.component.activate({ component: base }, meta(ops, "the base")));
    const peg = must(ops.solid.extrude({ sketch: sk.feature, distance: 3, name: "Peg" }, meta(ops, "a peg from the root's circle")));
    const own = ops.entries().map((r) => r.entry).find((e) => e.kind === "op" && e.stepId === peg.feature)!;
    expect((own as { decided?: Record<string, unknown> }).decided?.["profile_frame"]).toEqual([1, 0, 0, 0, 0, 1, 0, 40, 0, 0, 1, 20]);
    const pasted = must(ops.component.pasteNew({ component: part, translate: [100, 0, 0] }, meta(ops, "a copy")));
    expect(pasted.frozen_bodies).toEqual([]);
    const copyBase = ops.getState().components!.find((c) => c.name === "Base" && c.parent === pasted.component)!.id;
    const copied = stepIn(ops, "solid.extrude", copyBase);
    expect(copied.decided?.["profile_frame"]).toEqual([1, 0, 0, 0, 0, 1, 0, 40, 0, 0, 1, 0]);
    expect(copied.params["sketch"]).not.toBe(sk.feature);
    expectMovedCopy(ops, "Peg", "Peg (2)", [100, 0, 0]);
    expectMovedCopy(ops, "Plate", "Plate (2)", [100, 0, 0]);
    expect(bodies(reopen(ops))).toEqual(bodies(ops));
  });

  // Value: protects=upstream's cloned_path (cc 76): a sketch of an assembly on a face of its motor's second placement
  // names that placement by its path from the design root; pasted out of its top component into the root, the copy's
  // path is re-rooted at the copy's placement and the motor's copied placement, so the copy's pin stands on the copy's
  // second motor; a path through a placement made outside the copy (the copied part's sub placed in a rack placed in it)
  // is refused in upstream's words, landing nothing; fails_when=the copy's path still starts at the top component (its
  // sketch then fails), names the original's motor, or the outside placement is kept; why_new=PN5; seam=cadops
  // pasteNewComponent reroot; no_claim=a projection's path (the same walk, a sketch edit's reference).
  it("re-roots a copied path at the copy's placement and refuses one through an outside placement", () => {
    const ops = new PilotCadOps(kernel, solver);
    const top = must(ops.component.create({ name: "Top" }, meta(ops, "a top"))).component!;
    const asm = must(ops.component.create({ name: "Assembly", parent: top }, meta(ops, "an assembly"))).component!;
    const motor = must(ops.component.create({ name: "Motor", parent: asm }, meta(ops, "a motor"))).component!;
    const body = box(ops, "Motor body");
    const second = must(ops.occurrence.copy({ component: motor, translate: [30, 0, 0] }, meta(ops, "a second motor"))).feature;
    must(ops.component.activate({ component: asm }, meta(ops, "the assembly")));
    must(ops.sketch.create({ plane: { face: { step: body.feature, role: "top" }, path: [top, asm, second] } }, meta(ops, "on the second motor")));
    must(ops.sketch.circleCenter({ center: [5, 5], radius: 2 }, meta(ops, "a pin")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 4, name: "Pin" }, meta(ops, "the pin")));
    expectClose(world(ops, "Pin").bbox.min[0], 33, 1e-9);
    const pasted = must(ops.component.pasteNew({ component: asm, parent: "root", translate: [0, 50, 0] }, meta(ops, "a copy at the root")));
    const sketch = stepIn(ops, "sketch.create", pasted.component!);
    const copySecond = ops.entries().map((r) => r.entry).find((e): e is Extract<Entry, { kind: "op" }> => e.kind === "op" && e.command === "occurrence.copy" && e.component === pasted.component)!.stepId;
    expect((sketch.params["plane"] as { path: string[] }).path).toEqual([pasted.component, copySecond]);
    expectMovedCopy(ops, "Pin", "Pin (2)", [0, 50, 0]);
    expect(bodies(reopen(ops))).toEqual(bodies(ops));

    // A path through a placement the copy does not hold.
    const other = new PilotCadOps(kernel, solver);
    const p = must(other.component.create({ name: "Part" }, meta(other, "a part"))).component!;
    const sub = must(other.component.create({ name: "Sub", parent: p }, meta(other, "a sub"))).component!;
    const subBody = box(other, "Sub body");
    const rack = must(other.component.create({ name: "Rack", parent: "root" }, meta(other, "a rack"))).component!;
    must(other.component.activate({ component: p }, meta(other, "the part")));
    const rackInPart = must(other.occurrence.copy({ component: rack, parent: p }, meta(other, "the rack in the part"))).feature;
    must(other.component.activate({ component: rack }, meta(other, "the rack")));
    const subInRack = must(other.occurrence.copy({ component: sub, parent: rack, translate: [0, 20, 0] }, meta(other, "the sub in the rack"))).feature;
    must(other.component.activate({ component: p }, meta(other, "the part")));
    must(other.sketch.create({ plane: { face: { step: subBody.feature, role: "top" }, path: [p, rackInPart, subInRack] } }, meta(other, "on the racked sub")));
    must(other.sketch.circleCenter({ center: [5, 5], radius: 2 }, meta(other, "a pin")));
    must(other.sketch.finish({}, meta(other, "done")));
    const rev = other.getState().revision;
    const why = refused(other.component.pasteNew({ component: p, translate: [0, 50, 0] }, meta(other, "a copy")), "BadParams");
    expect(why.what).toMatch(/copied Sketch\d+ path has an external descendant/);
    expect(other.getState().revision).toBe(rev);
  });

  // Value: protects=upstream's paste_new_ignores_external_sibling_body_in_shared_external_move, with a cut through two
  // bodies for upstream's move of two: a step outside that changes the part's body and a body
  // outside it is brought into the copy narrowed to the part's body (upstream prepare_brought_kind), its root sketch
  // with it; the copy holds one body, and the outside body is neither copied nor changed; fails_when=the copy's cut
  // names the outside body (the paste is then refused as changing it), or the cut is frozen; why_new=PN4, PN5;
  // seam=pastenew.ts bringPlan, cadops broughtStep; no_claim=none.
  it("brings a cut outside that also cut a body outside it, narrowed to the part's body", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, "Base");
    const part = must(ops.component.create({ name: "Part" }, meta(ops, "a part"))).component!;
    box(ops, "Plate", 20);
    must(ops.component.activate({ component: "root" }, meta(ops, "the root")));
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a slot across both")));
    must(ops.sketch.rectangleTwoPoint({ p0: [5, 4], p1: [25, 6] }, meta(ops, "the slot")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 10, operation: "cut", targets: ["Base", "Plate"] }, meta(ops, "the slot cut through both")));
    const before = bodies(ops);
    expect(before).toEqual([["Base", "root", 900], ["Plate", "Part", 900]]);
    const n = ops.entries().length;
    const pasted = must(ops.component.pasteNew({ component: part, translate: [50, 0, 0] }, meta(ops, "a copy")));
    expect(pasted.frozen_bodies).toEqual([]);
    expect(pasted.notices ?? []).toEqual([]);
    expect(landed(ops, n).filter((e) => e[0].startsWith("solid.")).map((e) => [e[0], e[2]])).toEqual([["solid.extrude", pasted.component], ["solid.extrude", pasted.component]]);
    const cut = ops.entries().map((r) => r.entry).filter((e): e is Extract<Entry, { kind: "op" }> => e.kind === "op" && e.command === "solid.extrude" && e.component === pasted.component)[1]!;
    expect(cut.params["targets"]).toEqual(["Plate (2)"]);
    expect((cut.decided?.["targets"] as string[]).length).toBe(1);
    expect(bodies(ops)).toEqual([...before, ["Plate (2)", "Part (copy)", 900]]);
    expect(ops.getState().bodies.filter((b) => b.name.startsWith("Base")).length).toBe(1);
    expectMovedCopy(ops, "Plate", "Plate (2)", [50, 0, 0]);
    expect(bodies(reopen(ops))).toEqual(bodies(ops));
  });

  // Value: protects=a fillet made from outside on a part's body is brought into the copy as its own fillet (upstream's
  // BodyFrameSingle), on the copy's edge, so the copy's round and its box amend the copy alone; an amend of the
  // original's extrude leaves the copy; undo, redo and a cold replay agree; fails_when=the copy lacks the round, freezes
  // it (PN4), or follows the original; why_new=PN5; seam=pastenew.ts bringPlan; no_claim=none.
  it("brings a fillet made from outside on a part's body", () => {
    const ops = new PilotCadOps(kernel, solver);
    const part = must(ops.component.create({ name: "Part" }, meta(ops, "a part"))).component!;
    const ex = box(ops, "Block");
    must(ops.component.activate({ component: "root" }, meta(ops, "the root")));
    must(ops.solid.fillet({ edges: [{ step: ex.feature, role: CORNER }], radius: 2 }, meta(ops, "rounded from outside")));
    const before = bodies(ops);
    const n = ops.entries().length;
    const pasted = must(ops.component.pasteNew({ component: part, translate: [30, 0, 0] }, meta(ops, "a copy")));
    expect(pasted.frozen_bodies).toEqual([]);
    expect(pasted.notices ?? []).toEqual([]);
    expect(landed(ops, n).filter((e) => !e[0].startsWith("sketch.")).map((e) => [e[0], e[1]])).toEqual([["component.create", "a copy (component.create)"], ["solid.extrude", "a copy (solid.extrude)"], ["solid.fillet", "a copy (solid.fillet)"], ["component.rename", "a copy"]]);
    const round = stepIn(ops, "solid.fillet", pasted.component!);
    expect(round.params["edges"]).toEqual([{ step: stepIn(ops, "solid.extrude", pasted.component!).stepId, role: CORNER }]);
    expectMovedCopy(ops, "Block", "Block (2)", [30, 0, 0]);
    must(ops.amend(ex.feature, { distance: 20 }, meta(ops, "a taller original")));
    expectClose(world(ops, "Block (2)").volume_mm3!, 1000 - 4 * (1 - Math.PI / 4) * 10, 1e-6);
    must(ops.amend(round.stepId, { radius: 1 }, meta(ops, "a smaller round on the copy")));
    expectClose(world(ops, "Block (2)").volume_mm3!, 1000 - 1 * (1 - Math.PI / 4) * 10, 1e-6);
    expect(bodies(reopen(ops))).toEqual(bodies(ops));
    must(ops.edit.undo(meta(ops, "not smaller")));
    must(ops.edit.undo(meta(ops, "not taller")));
    must(ops.edit.undo(meta(ops, "no copy")));
    expect(bodies(ops)).toEqual(before);
    must(ops.edit.redo(meta(ops, "the copy again")));
    expectMovedCopy(ops, "Block", "Block (2)", [30, 0, 0]);
  });

  it.each([
    ["one edge", (step: string) => [{ step, role: CORNER }]],
    ["every edge", (step: string) => ({ all: step })],
  ] as const)("brings a chamfer of %s made from outside on a part's body", (_, edges) => {
    const ops = new PilotCadOps(kernel, solver);
    const part = must(ops.component.create({ name: "Part" }, meta(ops, "a part"))).component!;
    const ex = box(ops, "Block");
    must(ops.component.activate({ component: "root" }, meta(ops, "the root")));
    must(ops.solid.chamfer({ edges: edges(ex.feature), distance: 1, distance2: 2 }, meta(ops, "broken from outside")));
    const pasted = must(ops.component.pasteNew({ component: part, translate: [30, 0, 0] }, meta(ops, "a copy")));
    expect(pasted.frozen_bodies).toEqual([]);
    expect(pasted.notices ?? []).toEqual([]);
    const bevel = stepIn(ops, "solid.chamfer", pasted.component!);
    expect(bevel.params).toEqual({ edges: edges(stepIn(ops, "solid.extrude", pasted.component!).stepId), distance: 1, distance2: 2 });
    expectMovedCopy(ops, "Block", "Block (2)", [30, 0, 0]);
    // The copy's chamfer is its own: the original keeps its size.
    const original = world(ops, "Block").volume_mm3!;
    must(ops.amend(bevel.stepId, { distance: 0.5, distance2: null }, meta(ops, "a smaller one on the copy")));
    expectClose(world(ops, "Block").volume_mm3!, original);
    expect(world(ops, "Block (2)").volume_mm3!).toBeGreaterThan(original);
    expect(bodies(reopen(ops))).toEqual(bodies(ops));
  });
});

describe("Paste New of a chamfer with two distances", () => {
  it("keeps its sides when the copy's step ids are minted in one instant", () => {
    let t = Date.UTC(2026, 11, 22), at: number | null = null, drawn = 0;
    // Once `at` is set every id has the same time, and each sorts before the one minted before it.
    const ops = new PilotCadOps(kernel, solver, { now: () => at ?? (t += 1000), random: () => (at === null ? 0.5 : 0.99 - Math.floor(drawn++ / 16) / 32) });
    const part = must(ops.component.create({ name: "Part" }, meta(ops, "a part"))).component!;
    const block = box(ops, "Block");
    const beside = (x: number, y: number) => {
      must(ops.sketch.create({ plane: "XY" }, meta(ops, "a narrower one beside it")));
      must(ops.sketch.rectangleTwoPoint({ p0: [x, 0], p1: [x + 10, y] }, meta(ops, "the outline")));
      must(ops.sketch.finish({}, meta(ops, "done")));
      return must(ops.solid.extrude({ distance: 10, operation: "join", targets: ["Block"] }, meta(ops, "joined")));
    };
    const first = beside(10, 6), join = beside(20, 3);
    // The upright edge in the corner of the two joined ones, a face of each beside it: both face sideways, so which comes
    // first is up to the step ids in their names.
    const corner = ops.getState().steps.find((s) => s.stepId === join.feature)!.topology!.edges.find((e) => Math.hypot(e.midpoint[0] - 20, e.midpoint[1] - 3, e.midpoint[2] - 5) < 1e-6)!;
    for (const step of [block, first, join]) expect(corner.role).toContain(step.feature!);
    must(ops.solid.chamfer({ edges: [{ step: join.feature!, role: corner.role }], distance: 0.5, distance2: 2 }, meta(ops, "a gusset")));
    at = t + 1000;
    const pasted = must(ops.component.pasteNew({ component: part, translate: [30, 0, 0] }, meta(ops, "a copy")));
    const bevel = (component: string) => {
      const s = stepIn(ops, "solid.chamfer", component);
      return ops.getState().steps.find((x) => x.stepId === s.stepId)!.topology!.faces.find((f) => f.role.startsWith(`${s.stepId}:blend(`))!.normal;
    };
    expectClose(bevel(pasted.component!), bevel(part));
    expectMovedCopy(ops, "Block", "Block (2)", [30, 0, 0]);
  });
});

/** The replayer of `ops`, its state made over by `alter` while `run` runs (a stub for what the copy may do to a design). */
function withReplay<T>(ops: PilotCadOps, alter: (s: ReplayState) => ReplayState, run: () => T): T {
  const r = (ops as unknown as { replayer: { replay: (...a: unknown[]) => ReplayState } }).replayer;
  const own = Object.getPrototypeOf(r).replay as (...a: unknown[]) => ReplayState;
  r.replay = (...a: unknown[]) => alter(own.apply(r, a));
  try {
    return run();
  } finally {
    delete (r as { replay?: unknown }).replay;
  }
}

/** A part holding a block, a plate with a boss and a rounded corner, and a peg made in the root and moved in (frozen as
 *  "Peg Base" in the copy). */
function threeBodies(ops: PilotCadOps): { part: string; block: OpResult; plate: OpResult } {
  const part = must(ops.component.create({ name: "Part" }, meta(ops, "a part"))).component!;
  const block = box(ops, "Block", 50);
  const p = plate(ops);
  boss(ops, p);
  must(ops.solid.fillet({ edges: [{ step: p.feature, role: CORNER }], radius: 2 }, meta(ops, "a round corner")));
  must(ops.component.activate({ component: "root" }, meta(ops, "the root")));
  box(ops, "Peg", 70, 4);
  must(ops.component.moveBodies({ bodies: ["Peg"], component: part }, meta(ops, "the peg into the part")));
  return { part, block, plate: p };
}

describe("Paste New of moved work (PN6): the copy checked against the original", () => {
  // Value: protects=upstream's check of every copied body (cc 2007-2052): each body of the copied tree, made by a copied
  // step or frozen from a snapshot, is measured and meshed against its copy in its own component's frame, two meshes per
  // body, and the paste lands; fails_when=a body is skipped (a snapshot's, or one a later step changed), or the copy is
  // compared where it is placed rather than in its component; why_new=PN6; seam=copycheck.ts copyRefusal, cadops
  // pasteNewComponent; no_claim=surface bodies (measured, not probed).
  it("checks every body of the copy and lands it", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { part } = threeBodies(ops);
    const replayer = (ops as unknown as { replayer: { printMesh: (b: unknown, t: number) => unknown } }).replayer;
    const meshed: number[] = [];
    const own = Object.getPrototypeOf(replayer).printMesh as (b: unknown, t: number) => unknown;
    replayer.printMesh = (b, t) => (meshed.push(t), own.call(replayer, b, t));
    let pasted: OpResult;
    try {
      pasted = must(ops.component.pasteNew({ component: part, translate: [0, 80, 0] }, meta(ops, "a copy")));
    } finally {
      delete (replayer as { printMesh?: unknown }).printMesh;
    }
    expect(pasted.frozen_bodies).toEqual(["Peg"]);
    expect(meshed).toHaveLength(6);
    for (const [name, copy] of [["Block", "Block (2)"], ["Plate", "Plate (2)"], ["Peg", "Peg (2)"]] as const) expectMovedCopy(ops, name, copy, [0, 80, 0]);
  });

  // Value: protects=upstream's "copy geometry differs for body …" (cc 2051) and its refusal whole: a copy whose body
  // measures otherwise than the original's (here the kernel made to measure every new body 1 % larger, as a step whose
  // result depends on something the copy reads differently would) is refused, nothing of it stays in the log or the
  // state, and the snapshot written for the peg is dropped from the assets; fails_when=the copy lands, half of it stays,
  // or its snapshot asset is left behind; why_new=PN6; seam=copycheck.ts sameMeasures, cadops pasteNewComponent
  // inUnit/letGo; no_claim=which step made the difference (upstream does not say either).
  it("refuses whole a copy whose body measures otherwise", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { part } = threeBodies(ops);
    const before = bodies(ops), n = ops.entries().length;
    const added: string[] = [];
    const add = ops.assets.add.bind(ops.assets);
    ops.assets.add = (...a: Parameters<typeof add>) => {
      const r = add(...a);
      if (r.ok) added.push(r.value.asset);
      return r;
    };
    const replayer = (ops as unknown as { replayer: { kernel: typeof kernel } }).replayer;
    replayer.kernel = Object.create(kernel, { measure: { value: (b: Body) => { const m = kernel.measure(b); return { ...m, volume_mm3: m.volume_mm3! * 1.01 }; } } }) as typeof kernel;
    let why: string;
    try {
      why = refused(ops.component.pasteNew({ component: part }, meta(ops, "a copy")), "BadParams").what;
    } finally {
      replayer.kernel = kernel;
    }
    expect(why).toMatch(/copy geometry differs for body (Block|Plate|Peg)$/);
    expect(ops.entries()).toHaveLength(n);
    expect(bodies(ops)).toEqual(before);
    expect(added).toHaveLength(1);
    expect(ops.assets.has(added[0]!)).toBe(false);
  });

  // Value: protects=upstream's "copy produced an incomplete or unexpected set of bodies" (cc 1997) and "copy did not
  // reproduce body …" (cc 2010): a copy that holds fewer bodies than the copied tree, or whose body is not made by the
  // copy of the original's maker, is refused whole (here replay made to lose the copy's block, or to name another
  // maker for it); fails_when=the copy lands without one of the tree's bodies, or with a body it cannot match to the
  // original; why_new=PN6; seam=copycheck.ts copyRefusal; no_claim=how a real copy would lose a body (every case NuoCAD
  // knows is refused before it lands).
  it("refuses a copy that loses a body or cannot match one to the original", () => {
    for (const [lose, expected] of [[true, "copy produced an incomplete or unexpected set of bodies"], [false, "copy did not reproduce body Block"]] as const) {
      const ops = new PilotCadOps(kernel, solver);
      const { part } = threeBodies(ops);
      const before = bodies(ops), n = ops.entries().length;
      const why = withReplay(ops, (s) => {
        const b = s.bodies.get("Block (2)");
        if (!b) return s;
        const kept = new Map(s.bodies);
        if (lose) kept.delete("Block (2)");
        else kept.set("Block (2)", { ...b, maker: "elsewhere" });
        return { ...s, bodies: kept };
      }, () => refused(ops.component.pasteNew({ component: part }, meta(ops, "a copy")), "BadParams").what);
      expect(why).toBe(`component.paste_new: ${expected}`);
      expect(ops.entries()).toHaveLength(n);
      expect(bodies(ops)).toEqual(before);
    }
  });

  // Value: protects=upstream generated_copy_parameters_cannot_heal_an_unrelated_missing_reference (cc 1925): a copy that
  // changes how an original step built (here replay made to fail the original block's extrude once the copy's block
  // exists) is refused whole, the original step built as before; and a copied step that does not build names itself in
  // upstream's words ("copied feature failed"); fails_when=the copy lands over a changed original, or a failed copy step
  // is reported in other words; why_new=PN6; seam=copycheck.ts copyRefusal, copiedFeatureFailed; no_claim=a real
  // NuoCAD copy that changes an original step (replay builds the steps before it as they were).
  it("refuses a copy that changes an original step's error state", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { part, block } = threeBodies(ops);
    const n = ops.entries().length;
    const why = withReplay(ops, (s) => (s.bodies.has("Block (2)") ? { ...s, steps: s.steps.map((r) => (r.stepId === block.feature ? { ...r, status: "failed" as const, error: "stubbed" } : r)) } : s), () => refused(ops.component.pasteNew({ component: part }, meta(ops, "a copy")), "BadParams").what);
    expect(why).toBe("component.paste_new: copy would change an original feature's error state");
    expect(ops.entries()).toHaveLength(n);
    expect(ops.getState().steps.find((s) => s.stepId === block.feature)?.status).toBe("ok");
    expect(copiedFeatureFailed({ stepId: "s", command: "solid.extrude", status: "failed", error: "no faces", memoHit: false }, "the copy of Extrude1")).toBe("copied feature failed: the copy of Extrude1: no faces");
    expect(copiedFeatureFailed({ stepId: "s", command: "solid.extrude", status: "retracted", memoHit: false }, "x")).toBeNull();
  });

  // Value: protects=the check's cost on a component of about 30 steps (a plate, 26 holes and a fillet: one body of 30
  // faces): the paste with the check stays well under a second's work, the check itself a fraction of it; fails_when=
  // the probes walk every triangle for every point far more often than upstream's charge allows, or meshing is redone
  // per probe; why_new=PN6; seam=copycheck.ts bodyDiffers; no_claim=timings on a slower machine (the bounds are wide).
  it("keeps the check's cost reasonable on a component of about 30 steps", () => {
    const ops = new PilotCadOps(kernel, solver);
    const part = must(ops.component.create({ name: "Holed" }, meta(ops, "a part"))).component!;
    const p = plate(ops);
    for (let i = 0; i < 26; i++) must(ops.solid.hole({ position: [4 + (i % 13) * 2.6, i < 13 ? 8 : 22, 5], diameter: 1.5, targets: ["Plate"] }, meta(ops, `hole ${i + 1}`)));
    must(ops.solid.fillet({ edges: [{ step: p.feature, role: CORNER }], radius: 2 }, meta(ops, "a round corner")));
    const steps = ops.getState().steps.filter((s) => s.component === part || s.stepId === part).length;
    expect(steps).toBeGreaterThanOrEqual(30);
    const replayer = (ops as unknown as { replayer: CopyReads }).replayer;
    let checking = 0;
    const own = Object.getPrototypeOf(replayer).printMesh as CopyReads["printMesh"];
    replayer.printMesh = (b, t) => {
      const t0 = performance.now();
      try {
        return own.call(replayer, b, t);
      } finally {
        checking += performance.now() - t0;
      }
    };
    const t0 = performance.now();
    let pasted: OpResult;
    try {
      pasted = must(ops.component.pasteNew({ component: part, translate: [0, 40, 0] }, meta(ops, "a copy")));
    } finally {
      delete (replayer as { printMesh?: unknown }).printMesh;
    }
    const total = performance.now() - t0;
    expectMovedCopy(ops, "Plate", "Plate (2)", [0, 40, 0]);
    expect(pasted.component).toBeDefined();
    const original = (ops as unknown as { state: ReplayState }).state.bodies;
    const a = original.get("Plate")!.body, b = original.get("Plate (2)")!.body;
    expect(bodyDiffers(a, b, replayer)).toBeNull();
    const m = replayer.measure(a), tol = probeTolerance(m);
    const meshA = probeMesh(replayer.printMesh(a, tol)), meshB = probeMesh(replayer.printMesh(b, tol));
    expect(copyCheckWork(meshA.count, meshB.count)).toBeLessThan(COPY_CHECK_WORK / 20);
    const t1 = performance.now();
    expect(probesMatch(meshA, meshB, m.bbox, tol, tol)).toBe(true);
    const probing = performance.now() - t1;
    expect(checking + probing).toBeLessThan(2000);
    expect(total).toBeLessThan(10_000);
  });
});
