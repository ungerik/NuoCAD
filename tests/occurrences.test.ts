// Occurrences (step A1 of docs/plans/2026-11-18-extensions-mesh-assemblies.md): a component placed once or several
// times, each placement rigid. occurrence.copy, .move, .ground, .reparent and .properties, component.paste_new and
// component.mirror (as instance and as opposite_hand), the active placement, and how the placements read back from
// the log. Expected values follow upstream's semantics at b01cd9515700 (crates/engine/src/cmd/component.rs,
// component_properties.rs): occurrence names `<component>:<n>`, the design's first part grounded, a move in local or
// world space, a reparent keeping the world position, an instance mirror placing the same part where the mirror image
// stands.

import { describe, expect, it } from "vitest";
import { parseLog, serializeLog } from "../src/log/file.js";
import { DesignOps, loadableCommands, loadedParamsError, type OpResult } from "../src/ops/cadops.js";
import type { ComponentPropertiesResult } from "../src/ops/commands/component.properties.js";
import type { ComponentListResult } from "../src/ops/commands/component.list.js";
import type { OccurrencePropertiesResult } from "../src/ops/commands/occurrence.properties.js";
import type { SavedMesh } from "../src/ops/commands/file.save_mesh.js";
import type { ExportedStep } from "../src/ops/commands/file.export_step.js";
import { CadRuntime } from "../src/runtime/runtime.js";
import type { OpCall, Snapshot } from "../src/runtime/protocol.js";
import { moveOccurrenceCall, newMoveOccurrence } from "../src/ui/dialogs/occurrenceMove.js";
import { IMPLEMENTED } from "../src/ui/commands.js";
import { OCCURRENCE_KEYS } from "../src/ops/occurrences.js";
import { expectClose, kernel, meta, must, refused, solver } from "./support.js";

/** A 20 × 10 × 5 box at the origin of the active component. */
function box(ops: DesignOps, name: string, size: [number, number, number] = [20, 10, 5]): OpResult {
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch for the box")));
  must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [size[0], size[1]] }, meta(ops, "the outline")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  return must(ops.solid.extrude({ distance: size[2], name }, meta(ops, "the box")));
}

/** A design with one component, Bracket, holding the box Block. */
function bracket(): { ops: DesignOps; comp: string; extrude: string } {
  const ops = new DesignOps(kernel, solver);
  const comp = must(ops.component.create({ name: "Bracket" }, meta(ops, "the bracket part"))).component!;
  const ex = box(ops, "Block");
  return { ops, comp, extrude: ex.feature };
}

const props = (ops: DesignOps, params: Record<string, unknown>) => must(ops.read("component.properties", params)) as ComponentPropertiesResult;
const occProps = (ops: DesignOps, params: Record<string, unknown>) => must(ops.read("occurrence.properties", params)) as OccurrencePropertiesResult;

/** A cold replay of the log as a file would hold it: serialised, parsed with the loader's checks, replayed. */
function reopen(ops: DesignOps): DesignOps {
  const parsed = parseLog(serializeLog(ops.entries(), "2026-12-20T00:00:00.000Z"), loadableCommands(), loadedParamsError);
  if (!parsed.ok) throw new Error(parsed.error.what);
  return DesignOps.fromEntries(kernel, solver, parsed.log.entries.map((r) => r.entry));
}

describe("occurrence.copy and placements (plan A1)", () => {
  // Value: protects=a component placed twice is one definition shown in two places, named `<name>:<n>`, the first
  // grounded by upstream's default, each place measured where it stands; fails_when=a copy duplicates bodies, the world
  // matrix is composed in the wrong order, or measures stay in the component's own frame; why_new=A1 adds placements;
  // seam=replay.ts runOccurrenceCopy, occurrences.ts componentInstances; no_claim=the viewport's drawing.
  it("places a component again, names and grounds each placement, and measures every place in the world", () => {
    const { ops, comp } = bracket();
    const copy = must(ops.occurrence.copy({ component: "Bracket", translate: [50, 0, 0] }, meta(ops, "a second bracket")));
    expect(copy.occurrence).toBe(copy.feature);
    expect(copy.occurrence_name).toBe("Bracket:2");
    expect(copy.grounded).toBe(false);
    expect(copy.transform).toEqual([1, 0, 0, 50, 0, 1, 0, 0, 0, 0, 1, 0]);

    const state = ops.getState();
    expect(state.bodies.map((b) => b.name)).toEqual(["Block"]);
    expect(state.occurrences!.map((o) => [o.name, o.grounded])).toEqual([["Bracket:1", true], ["Bracket:2", false]]);
    expect(state.instances![comp]!.map((i) => i.world[3])).toEqual([0, 50]);

    // The component where its first placement puts it; the design with every placement.
    expect(props(ops, { component: "Bracket" }).total.bbox).toEqual({ min: [0, 0, 0], max: [20, 10, 5] });
    const all = props(ops, { component: "root" });
    expect(all.body_count).toBe(2);
    expect(all.bodies.map((b) => b.path)).toEqual([[comp], [copy.occurrence]]);
    expectClose(all.total.volume_mm3, 2000, 1e-6);
    expect(all.total.bbox).toEqual({ min: [0, 0, 0], max: [70, 10, 5] });

    const p = occProps(ops, { occurrence: "Bracket:2" });
    expect(p.placement.world.position).toEqual([50, 0, 0]);
    expectClose(p.total.center_of_mass!, [60, 5, 2.5], 1e-9);

    const list = must(ops.read("component.list", {})) as ComponentListResult;
    expect(list.components[1]!.occurrences.map((o) => o.name)).toEqual(["Bracket:1", "Bracket:2"]);
    expect(list.pending_moves).toEqual([]);

    // Undo takes the placement away; the body stays (it belongs to the component, not the placement).
    must(ops.edit.undo(meta(ops, "undo the copy")));
    expect(ops.getState().occurrences!.map((o) => o.name)).toEqual(["Bracket:1"]);
    expect(ops.getState().bodies.map((b) => b.name)).toEqual(["Block"]);
  });

  // Value: protects=the commands refuse what would break the tree or what is not ported, naming the key;
  // fails_when=a copy into itself lands (an endless placement) or a mirror placement is taken from a caller;
  // why_new=A1; seam=cadops copyOccurrence, occurrenceParamsError; no_claim=hostile params (hostile-params.test.ts).
  it("refuses a copy into itself, a mirror spec from a caller, and the move modes not ported", () => {
    const { ops } = bracket();
    expect(refused(ops.occurrence.copy({ component: "Bracket", parent: "Bracket" }, meta(ops, "into itself")), "BadParams").what).toMatch(/contain itself/);
    expect(refused(ops.occurrence.copy({ component: "root" }, meta(ops, "the design")), "BadParams").what).toMatch(/placed nowhere/);
    refused(ops.occurrence.copy({ component: "Bracket", mirror: { of: "x", plane: { origin: [0, 0, 0], normal: [1, 0, 0] }, axis: 0 } }, meta(ops, "a mirror")), "BadParams");
    must(ops.occurrence.copy({ component: "Bracket" }, meta(ops, "a copy")));
    for (const bad of [{ capture: false, translate: [1, 0, 0] }, { keep_joints: true, translate: [1, 0, 0] }, { until_contact: {}, translate: [1, 0, 0] }, { matrix: [2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] }, { translate: [1, 0, 0], to_matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] }]) {
      refused(ops.occurrence.move({ occurrence: "Bracket:2", ...bad }, meta(ops, "a move not ported")), "BadParams");
    }
  });
});

describe("occurrence.move, .ground and .reparent (plan A1)", () => {
  // Value: protects=a 4×4 written column by column is refused by name, with how to put it right (upstream #33360,
  // a_listed_transform_given_to_to_matrix_is_refused_as_column_major); fails_when=it gets the general matrix refusal, or
  // a projective matrix is called column-major; why_new=#33360; seam=geom/placement columnMajorProblem.
  it("says a column-major matrix is one, and leaves the placement", () => {
    const { ops } = bracket();
    must(ops.occurrence.copy({ component: "Bracket", translate: [5, 5, 5] }, meta(ops, "a second bracket")));
    const columns = [[0, 1, 0, 0], [-1, 0, 0, 0], [0, 0, 1, 0], [0, -222.1, 0, 1]];
    for (const given of [columns, columns.flat()]) {
      for (const k of ["to_matrix", "matrix"]) {
        expect(refused(ops.occurrence.move({ occurrence: "Bracket:2", [k]: given }, meta(ops, "column-major")), "BadParams").what).toMatch(new RegExp(`\`${k}\` is column-major .*transpose it$`));
      }
      expect(refused(ops.occurrence.copy({ component: "Bracket", transform: given }, meta(ops, "column-major")), "BadParams").what).toMatch(/column-major/);
      expect(refused(ops.component.create({ name: "Plate", transform: given }, meta(ops, "column-major")), "BadParams").what).toMatch(/column-major/);
      expect(refused(ops.solid.move({ bodies: ["Block"], matrix: given }, meta(ops, "column-major")), "BadParams").what).toMatch(/column-major/);
    }
    expect(ops.getState().occurrences![1]!.transform).toEqual([1, 0, 0, 5, 0, 1, 0, 5, 0, 0, 1, 5]);
    const rows = [0, 1, 2, 3].map((r) => columns.map((c) => c[r]!));
    expect(must(ops.occurrence.move({ occurrence: "Bracket:2", to_matrix: rows }, meta(ops, "transposed"))).transform).toEqual([0, -1, 0, 0, 1, 0, 0, -222.1, 0, 0, 1, 0]);
    for (const projective of [[[1, 0, 0, 3], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0.5, 1]], [[2, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [1, 2, 3, 1]]]) {
      expect(refused(ops.occurrence.move({ occurrence: "Bracket:2", to_matrix: projective }, meta(ops, "projective")), "BadParams").what).not.toMatch(/column-major/);
    }
  });

  // Value: protects=a move amends the placing entry (owner decision 2026-12-20: no history step), local and world space
  // compose as upstream (local T' = M·T, world T' = inv(Wp)·M·Wp·T), grounded placements refuse unless move_grounded,
  // a plain-number angle is degrees; fails_when=the composition order flips or a move lands as a step; why_new=A1;
  // seam=cadops moveOccurrence, amendPlacement; no_claim=joints.
  it("moves a placement in local and world space by amending its entry, and guards grounded ones", () => {
    const { ops } = bracket();
    must(ops.occurrence.copy({ component: "Bracket", translate: [50, 0, 0] }, meta(ops, "a second bracket")));
    const steps = ops.getState().steps.length;

    expect(refused(ops.occurrence.move({ occurrence: "Bracket:1", translate: [1, 0, 0] }, meta(ops, "the grounded one")), "Disabled").what).toMatch(/grounded/);
    // A plain number is degrees, as every NuoCAD angle (upstream reads it as radians and adds an angle_note).
    const turned = must(ops.occurrence.move({ occurrence: "Bracket:2", axis: [0, 0, 1], angle: 90, origin: [50, 0, 0] }, meta(ops, "a quarter turn")));
    expect(turned.warnings.some((w) => w.startsWith("angle_note"))).toBe(false);
    // In the parent's frame (upstream's `local`), about the placement's own origin at x 50, which stays.
    expect(turned.transform).toEqual([0, -1, 0, 50, 1, 0, 0, 0, 0, 0, 1, 0]);
    const degrees = must(ops.occurrence.move({ occurrence: "Bracket:2", axis: [0, 0, 1], angle: "-90 deg", origin: [50, 0, 0] }, meta(ops, "back")));
    expect(degrees.warnings).toEqual([]);
    expect(degrees.transform).toEqual([1, 0, 0, 50, 0, 1, 0, 0, 0, 0, 1, 0]);
    // Without `origin` the turn is about the frame's origin, which carries x 50 to y 50.
    must(ops.occurrence.move({ occurrence: "Bracket:2", axis: [0, 0, 1], angle: "90 deg" }, meta(ops, "about the origin")));
    expect(ops.getState().occurrences![1]!.transform).toEqual([0, -1, 0, 0, 1, 0, 0, 50, 0, 0, 1, 0]);
    const placed = must(ops.occurrence.move({ occurrence: "Bracket:2", to_matrix: [1, 0, 0, 5, 0, 1, 0, 6, 0, 0, 1, 7] }, meta(ops, "outright")));
    expect(placed.transform).toEqual([1, 0, 0, 5, 0, 1, 0, 6, 0, 0, 1, 7]);
    const grounded = must(ops.occurrence.move({ occurrence: "Bracket:1", translate: [0, 0, 3], move_grounded: true }, meta(ops, "the grounded one too")));
    expect([grounded.transform![11], grounded.grounded]).toEqual([3, true]);

    // No step was added: each move amended the entry that placed the occurrence, and undo takes the last back.
    expect(ops.getState().steps.length).toBe(steps);
    must(ops.edit.undo(meta(ops, "undo")));
    expect(ops.getState().occurrences![0]!.transform[11]).toBe(0);
  });

  // Value: protects=grounding toggles and is kept in the log; a reparent keeps the world position and the placement
  // follows its new parent afterwards; fails_when=reparent forgets the inverse of the new parent's world or the parent
  // amend is refused on load; why_new=A1; seam=cadops groundOccurrence, reparentOccurrence, loadedParamsError;
  // no_claim=a reparent across a component placed twice (parent_path picks one).
  it("toggles grounding, reparents keeping the world position, and reads back the same from the log", () => {
    const { ops, comp } = bracket();
    must(ops.occurrence.copy({ component: "Bracket", translate: [50, 0, 0] }, meta(ops, "a second bracket")));
    expect(must(ops.occurrence.ground({ occurrence: "Bracket:2" }, meta(ops, "ground it"))).grounded).toBe(true);
    expect(must(ops.occurrence.ground({ occurrence: "Bracket:2" }, meta(ops, "and free it"))).grounded).toBe(false);

    const frame = must(ops.component.create({ name: "Frame", parent: "root" }, meta(ops, "a frame"))).component!;
    expect(ops.getState().occurrences!.find((o) => o.name === "Frame:1")!.grounded).toBe(false);
    must(ops.occurrence.move({ occurrence: "Frame:1", translate: [0, 0, 100] }, meta(ops, "lift the frame")));
    const moved = must(ops.occurrence.reparent({ occurrence: "Bracket:2", parent: "Frame" }, meta(ops, "into the frame")));
    expect(moved.parent).toBe(frame);
    expect(moved.transform).toEqual([1, 0, 0, 50, 0, 1, 0, 0, 0, 0, 1, -100]);
    expect(ops.getState().instances![comp]![1]!.world).toEqual([1, 0, 0, 50, 0, 1, 0, 0, 0, 0, 1, 0]);
    // It follows the frame now.
    must(ops.occurrence.move({ occurrence: "Frame:1", translate: [0, 0, 10] }, meta(ops, "lift the frame further")));
    expect(ops.getState().instances![comp]![1]!.world[11]).toBe(10);

    // Turn the frame a quarter about z: a move in the parent's frame (local) and one in world axes now differ.
    must(ops.occurrence.move({ occurrence: "Frame:1", axis: [0, 0, 1], angle: "90 deg" }, meta(ops, "turn the frame")));
    const before = ops.getState().instances![comp]![1]!.world;
    must(ops.occurrence.move({ occurrence: "Bracket:2", translate: [10, 0, 0] }, meta(ops, "along the frame's x")));
    const local = ops.getState().instances![comp]![1]!.world;
    expectClose([local[3]! - before[3]!, local[7]! - before[7]!], [0, 10], 1e-9);
    must(ops.occurrence.move({ occurrence: "Bracket:2", translate: [10, 0, 0], space: "world" }, meta(ops, "along the world's x")));
    const world = ops.getState().instances![comp]![1]!.world;
    expectClose([world[3]! - local[3]!, world[7]! - local[7]!], [10, 0], 1e-9);

    const cold = reopen(ops);
    expect(cold.getState().occurrences).toEqual(ops.getState().occurrences);
    expect(cold.getState().instances).toEqual(ops.getState().instances);
  });

  // Value: protects=the active placement is session state that commands read (in_place against it) and that a change
  // which removes the placement drops; fails_when=activate takes a placement of another component, or the path
  // survives the placement; why_new=A1; seam=cadops activateComponent, activePath; no_claim=the viewport's sketch frame.
  it("activates an exact placement and drops it when the placement goes", () => {
    const { ops, comp } = bracket();
    const copy = must(ops.occurrence.copy({ component: "Bracket", translate: [50, 0, 0] }, meta(ops, "a second bracket")));
    const r = must(ops.component.activate({ component: "Bracket", occurrence: "Bracket:2" }, meta(ops, "work on the second")));
    expect(r.active_path).toEqual([copy.occurrence]);
    expect(ops.getState().activePath).toEqual([copy.occurrence]);
    expect((must(ops.read("component.list", {})) as ComponentListResult).active_path).toEqual([copy.occurrence]);
    refused(ops.component.activate({ component: "root", occurrence: "Bracket:2" }, meta(ops, "the design")), "BadParams");
    must(ops.component.activate({ component: comp, path: [comp] }, meta(ops, "the first by path")));
    expect(ops.activePath).toEqual([comp]);
    must(ops.component.activate({ component: comp, occurrence: "Bracket:2" }, meta(ops, "the second again")));
    must(ops.edit.undo(meta(ops, "undo the copy")));
    expect(ops.activePath).toEqual([]);
  });

  // Value: protects=a reparent back to the design from a component, and the placement component.create records;
  // fails_when=the amend clears `parent` and replay falls back to the component the entry was made in, or
  // component.create validates `transform`/`grounded` and then drops them; why_new=A1; seam=cadops reparentOccurrence,
  // createComponent; no_claim=parent_path on component.create.
  it("reparents back to the design keeping the world position, and records component.create's placement", () => {
    const ops = new DesignOps(kernel, solver);
    must(ops.component.create({ name: "Frame" }, meta(ops, "a frame")));
    must(ops.occurrence.move({ occurrence: "Frame:1", translate: [100, 0, 0], move_grounded: true }, meta(ops, "move the frame")));
    must(ops.component.create({ name: "Bracket" }, meta(ops, "a bracket in the frame")));
    box(ops, "Block");
    const out = must(ops.occurrence.reparent({ occurrence: "Bracket:1", parent: "root" }, meta(ops, "back to the design")));
    expect(out.parent).toBe("root");
    expect(out.transform).toEqual([1, 0, 0, 100, 0, 1, 0, 0, 0, 0, 1, 0]);
    expect(reopen(ops).getState().occurrences).toEqual(ops.getState().occurrences);

    const placed = must(ops.component.create({ name: "Spacer", parent: "root", grounded: true, transform: [1, 0, 0, 5, 0, 1, 0, 0, 0, 0, 1, 0] }, meta(ops, "a placed part")));
    const spacer = ops.getState().occurrences!.find((o) => o.id === placed.component)!;
    expect([spacer.transform[3], spacer.grounded]).toEqual([5, true]);
  });

  // Value: protects=occurrence.reparent refuses a move that would put a component inside itself (an endless
  // placement), a move into the parent it is in, and a move of a mirror's placement, and changes nothing when it
  // refuses; fails_when=the cycle guard lets Frame land inside Bracket while Bracket sits in Frame, so componentInstances
  // stops at the depth limit, or a refused reparent still lands an amend; why_new=pre-landing review: no reparent
  // refusal had a test; seam=cadops reparentOccurrence, occurrences.ts wouldContainItself; no_claim=the depth limit.
  it("refuses a reparent into itself, into the parent it is in, and of a mirror's placement", () => {
    const { ops } = bracket();
    must(ops.component.create({ name: "Frame", parent: "root" }, meta(ops, "a frame")));
    must(ops.occurrence.copy({ component: "Bracket" }, meta(ops, "a second bracket")));
    must(ops.occurrence.reparent({ occurrence: "Bracket:2", parent: "Frame" }, meta(ops, "into the frame")));
    const rev = ops.getState().revision;
    expect(refused(ops.occurrence.reparent({ occurrence: "Frame:1", parent: "Bracket" }, meta(ops, "the frame into its bracket")), "BadParams").what).toMatch(/contain itself/);
    expect(refused(ops.occurrence.reparent({ occurrence: "Bracket:2", parent: "Frame" }, meta(ops, "again")), "BadParams").what).toMatch(/already/);
    expect(ops.getState().revision).toBe(rev);
    const mirror = must(ops.component.mirror({ components: ["Bracket:1"], plane: "YZ" }, meta(ops, "a mirrored bracket"))).placements![0]!;
    expect(refused(ops.occurrence.reparent({ occurrence: mirror.occurrence, parent: "Frame" }, meta(ops, "the mirror into the frame")), "Disabled").what).toMatch(/follows its source/);
  });
});

describe("component.paste_new and component.mirror (plan A1)", () => {
  // Value: protects=Paste New copies the component's history under new ids, so the copy changes on its own;
  // fails_when=a copied step still names the source's steps, or the copy is placed at the source's spot ignoring
  // translate; why_new=A1; seam=cadops pasteNewComponent; no_claim=materials (tests/materials.test.ts) and styles (not ported).
  it("pastes an independent copy that changes on its own", () => {
    const { ops, extrude } = bracket();
    const pasted = must(ops.component.pasteNew({ component: "Bracket", translate: [0, 40, 0] }, meta(ops, "an independent copy")));
    expect(pasted.name).toBe("Bracket (copy)");
    expect(pasted.occurrence_name).toBe("Bracket (copy):1");
    expect(pasted.transform).toEqual([1, 0, 0, 0, 0, 1, 0, 40, 0, 0, 1, 0]);
    const copyBody = ops.getState().bodies.find((b) => b.component === pasted.component)!;
    expect(copyBody.name).toBe("Block (2)");
    must(ops.amend(extrude, { distance: 9 }, meta(ops, "a taller source")));
    const bodies = ops.getState().bodies;
    expect(bodies.find((b) => b.name === "Block")!.measures.bbox.max[2]).toBeCloseTo(9, 9);
    expect(bodies.find((b) => b.name === "Block (2)")!.measures.bbox.max[2]).toBeCloseTo(5, 9);
    // One unit: one undo takes the whole copy back.
    must(ops.edit.undo(meta(ops, "undo the taller source")));
    must(ops.edit.undo(meta(ops, "undo the paste")));
    expect(ops.getState().bodies.map((b) => b.name)).toEqual(["Block"]);
  });

  // Value: protects=Paste New refuses a copy into the component itself without landing anything, and copies a component
  // holding a body made outside it and moved in as frozen geometry (step PN3 of the extensions plan's Paste New of moved
  // work), the original body left where it is; fails_when=the copy lands inside its own source (a component inside
  // itself), half-built, or takes the original body into itself (the probe of 2026-12-20); why_new=pre-landing review:
  // only the happy path had a test; PN2 changed the second case's reason and PN3 made it a copy;
  // seam=cadops pasteNewComponent; no_claim=extension steps outside the component, a copied step that fails to build.
  it("refuses a paste into the component itself, and copies a body moved in from outside as frozen geometry", () => {
    const { ops } = bracket();
    const rev = ops.getState().revision;
    expect(refused(ops.component.pasteNew({ component: "Bracket", parent: "Bracket" }, meta(ops, "into itself")), "BadParams").what).toMatch(/inside it/);
    expect(ops.getState().revision).toBe(rev);
    const holder = must(ops.component.create({ name: "Holder", parent: "root" }, meta(ops, "a holder"))).component!;
    must(ops.component.moveBodies({ bodies: ["Block"], component: "Holder" }, meta(ops, "the block into the holder")));
    const pasted = must(ops.component.pasteNew({ component: "Holder" }, meta(ops, "a copy of the holder")));
    expect(pasted.frozen_bodies).toEqual(["Block"]);
    expect(ops.getState().bodies.map((b) => [b.name, b.component])).toEqual([["Block", holder], ["Block (2)", pasted.component]]);
  });

  // Value: protects=upstream's component.mirror (owner decision 2026-12-20, in place of decision 23's reflected
  // placement): as instance, the same part placed rigidly where its mirror image stands, the symmetry found on the part's
  // own mid-plane; as opposite_hand, a new `<name> (mirror)` part whose bodies are the exact mirror image and follow
  // their source; fails_when=the mirrored placement is computed in the wrong order, the reflection reverses the solid
  // inside out, or the mirror body stops following; why_new=A1; seam=occurrences.ts mirroredTransform,
  // replay.ts runMirrorBody; no_claim=construction planes (not ported).
  it("mirrors a symmetric part as an instance and an asymmetric one as the opposite hand, both following the source", () => {
    const { ops, comp, extrude } = bracket();
    const inst = must(ops.component.mirror({ components: ["Bracket:1"], plane: "YZ" }, meta(ops, "the other side")));
    expect(inst.placements).toEqual([{ component: comp, occurrence: inst.feature, name: "Bracket:2", as: "instance" }]);
    // The box spans x 0..20; its own mid-plane is x 10, so the mirror image (x -20..0) is the box moved by -20.
    expect(ops.getState().occurrences![1]!.transform).toEqual([1, 0, 0, -20, 0, 1, 0, 0, 0, 0, 1, 0]);
    expect(occProps(ops, { occurrence: "Bracket:2" }).total.bbox).toEqual({ min: [-20, 0, 0], max: [0, 10, 5] });
    expect(refused(ops.occurrence.move({ occurrence: "Bracket:2", translate: [1, 0, 0] }, meta(ops, "move the mirror")), "Disabled").what).toMatch(/mirror/);

    const opp = must(ops.component.mirror({ components: ["Bracket:1"], plane: "XZ", as: "opposite_hand" }, meta(ops, "the opposite hand")));
    const hand = opp.placements![0]!;
    expect(hand.name).toBe("Bracket (mirror):1");
    const mirrored = ops.getState().bodies.find((b) => b.component === hand.component)!;
    expect(mirrored.name).toBe("Block (mirror)");
    expectClose(mirrored.measures.volume_mm3!, 1000, 1e-6);
    expect(props(ops, { component: hand.component }).total.bbox).toEqual({ min: [0, -10, 0], max: [20, 0, 5] });

    // Both follow the source: a longer box moves the instance's mirror and grows the mirror body.
    must(ops.amend(extrude, { distance: 8 }, meta(ops, "a taller box")));
    expect(ops.getState().bodies.find((b) => b.name === "Block (mirror)")!.measures.bbox.max[2]).toBeCloseTo(8, 9);
    const cold = reopen(ops);
    expect(cold.getState().occurrences).toEqual(ops.getState().occurrences);
    expect(cold.getState().bodies.map((b) => [b.name, b.measures.volume_mm3])).toEqual(ops.getState().bodies.map((b) => [b.name, b.measures.volume_mm3]));
  });

  // Value: protects=an opposite-hand mirror's placement follows a source that is not at the identity; fails_when=the
  // `mirror` component.mirror passes to component.create is dropped and the mirrored part stays at its own origin;
  // why_new=A1; seam=cadops createComponent, occurrences.ts mirroredTransform; no_claim=custom planes.
  it("places an opposite-hand mirror of a moved part across the plane", () => {
    const { ops } = bracket();
    must(ops.occurrence.move({ occurrence: "Bracket:1", translate: [0, 30, 0], move_grounded: true }, meta(ops, "move the source")));
    const hand = must(ops.component.mirror({ components: ["Bracket:1"], plane: "XZ", as: "opposite_hand" }, meta(ops, "the opposite hand"))).placements![0]!;
    // The source spans y 30..40, so its mirror image across XZ spans y -40..-30.
    expect(occProps(ops, { occurrence: hand.occurrence }).total.bbox).toEqual({ min: [0, -40, 0], max: [20, -30, 5] });
  });

  // Value: protects=a part that is not symmetric about any of its mid-planes is refused as instance (it would not be
  // the mirror image), naming opposite_hand; fails_when=the symmetry check passes every part; why_new=A1;
  // seam=Replayer.symmetricIn; no_claim=near-symmetric parts within tolerance.
  it("refuses an instance mirror of a part that is not symmetric", () => {
    const ops = new DesignOps(kernel, solver);
    must(ops.component.create({ name: "Wedge" }, meta(ops, "a part")));
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    must(ops.sketch.line({ points: [[0, 0], [20, 0], [0, 10]], closed: true }, meta(ops, "a right triangle")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 5, name: "Wedge" }, meta(ops, "the wedge")));
    expect(refused(ops.component.mirror({ components: ["Wedge:1"], plane: "YZ", symmetry: "X" }, meta(ops, "a mirror")), "BadParams").what).toMatch(/opposite_hand/);
  });
});

describe("moving geometry between placed components (plan A1)", () => {
  // Value: protects=a body keeps its place in the world when it moves to a part that stands elsewhere, and a feature moves
  // only where both stand in the same single place, so the geometry does not jump or multiply; fails_when=move_bodies lands
  // the body in its old coordinates; why_new=A1 makes components stand apart; seam=cadops moveBodiesComponent and
  // placementsDiffer; no_claim=moving features with their placement (not ported). tests/placing.test.ts has the rest.
  it("moves bodies between components that stand in different places, and refuses to move features", () => {
    const { ops } = bracket();
    must(ops.component.create({ name: "Other", parent: "root" }, meta(ops, "another part")));
    // Both at the design's origin, each once: the move keeps the geometry where it is.
    must(ops.component.moveBodies({ bodies: ["Block"], component: "Other" }, meta(ops, "into the other part")));
    must(ops.edit.undo(meta(ops, "back")));
    must(ops.occurrence.move({ occurrence: "Other:1", translate: [0, 0, 30] }, meta(ops, "lift the other part")));
    const world = props(ops, { component: "root" }).total.bbox;
    must(ops.component.moveBodies({ bodies: ["Block"], component: "Other" }, meta(ops, "where it is")));
    expect(props(ops, { component: "root" }).total.bbox).toEqual(world);
    must(ops.edit.undo(meta(ops, "back")));
    expect(refused(ops.component.moveFeatures({ features: ["Extrude1"], component: "Other" }, meta(ops, "a jump")), "BadParams").what).toMatch(/placed differently/);
    must(ops.occurrence.move({ occurrence: "Other:1", translate: [0, 0, -30] }, meta(ops, "back down")));
    must(ops.occurrence.copy({ component: "Bracket", translate: [40, 0, 0] }, meta(ops, "a second bracket")));
    expect(refused(ops.component.moveFeatures({ features: ["Extrude1"], component: "Other" }, meta(ops, "out of a part placed twice")), "BadParams").what).toMatch(/placed more than once/);
  });
});

describe("checks between placed parts (plan A1)", () => {
  /** Two parts, A and B, each a 10 mm cube at its own origin: they overlap where both stand at the design's origin. */
  function twoParts(): DesignOps {
    const ops = new DesignOps(kernel, solver);
    for (const n of ["A", "B"]) {
      must(ops.component.create({ name: n, parent: "root" }, meta(ops, `part ${n}`)));
      box(ops, `Box${n}`, [10, 10, 10]);
    }
    return ops;
  }
  type Hits = { count: number; interferences: { a: string; b: string; a_part: { component: string; path: string[] }; b_part: { component: string; path: string[] } }[] };
  const hits = (ops: DesignOps, params: Record<string, unknown> = {}) => must(ops.read("inspect.interference", params)) as Hits;

  // Value: protects=the overlap, clearance and gap checks see each part where its placement puts it and every placed
  // copy, as upstream's world state (doc eval.rs world_state: "Body1 (Occ:2)" for a further instance); fails_when=a
  // moved part is checked at its component's origin (an overlap reported 100 mm away), or a second placement is never
  // checked; why_new=pre-landing review (red team): the checks read the bodies as built; seam=worldBodies,
  // inspect.interference, .clearance, .gap; no_claim=envelopes, library threads.
  it("checks a moved part where it stands, and every placed copy by its world name", () => {
    const ops = twoParts();
    expect(hits(ops).count).toBe(1);
    must(ops.occurrence.move({ occurrence: "B:1", translate: [100, 0, 0] }, meta(ops, "move B away")));
    expect(hits(ops).count).toBe(0);
    const gap = must(ops.read("inspect.gap", { a: "BoxA", b: "BoxB" })) as { gap_mm: number; b_side: { faces: { role: string }[] } };
    expect(gap.gap_mm).toBeCloseTo(90, 6);
    // The face where the gap ends is named on the moved part as on the part as built (faces keep their order).
    expect(gap.b_side.faces.length).toBeGreaterThan(0);

    must(ops.occurrence.copy({ component: "B", transform: [1, 0, 0, 5, 0, 1, 0, 0, 0, 0, 1, 0] }, meta(ops, "a second B, into A")));
    const crossed = hits(ops);
    expect(crossed.interferences.map((h) => [h.a, h.b])).toEqual([["BoxA", "BoxB (B:2)"]]);
    expect([crossed.interferences[0]!.a_part.path, crossed.interferences[0]!.b_part]).toEqual([["A:1"], { component: "B", path: ["B:2"], path_ids: [] }]);
    const clear = must(ops.read("inspect.clearance", { clearance: 1 })) as { overlaps: { a: string; b: string }[] };
    expect(clear.overlaps.map((o) => [o.a, o.b])).toEqual([["BoxA", "BoxB (B:2)"]]);
    expect((must(ops.read("inspect.gap", { a: "BoxA", b: "BoxB (B:2)" })) as { overlap_mm3: number }).overlap_mm3).toBeCloseTo(500, 6);
    refused(ops.read("inspect.gap", { a: "BoxA", b: "BoxB (B:3)" }), "UnresolvedReference");
    // skip_within: occurrence drops pairs inside one placement only; component drops pairs under one placed component.
    expect(hits(ops, { skip_within: "occurrence" }).count).toBe(1);
    // A body of the design that already has a further place's world name keeps it; the place is numbered.
    must(ops.component.activate({ component: "root" }, meta(ops, "back to the design")));
    box(ops, "BoxB (B:2)", [1, 1, 1]);
    expect(Object.keys((must(ops.read("inspect.clearance", { nearest: 1 })) as { nearest: Record<string, unknown> }).nearest).sort()).toEqual(["BoxA", "BoxB", "BoxB (B:2)", "BoxB (B:2) 2"]);
  });

  // Value: protects=a body inside a part placed twice is named by its whole path from the design, as upstream's
  // placed_name ("Shaft (Hinge:2/Pin:1)"), in the checks, the mesh file and the STEP file alike; fails_when=the label
  // names only the last placement ("Pin:1"), which both copies share, so the second reads as a collision ("... 2") and
  // the files and checks name it differently; why_new=the second review's red team; seam=placementLabel; no_claim=
  // upstream's id fallback for two placements with one label.
  it("names a body in a part placed twice by its whole path", () => {
    const ops = new DesignOps(kernel, solver);
    must(ops.component.create({ name: "Hinge" }, meta(ops, "the hinge")));
    must(ops.component.create({ name: "Pin" }, meta(ops, "its pin")));
    box(ops, "Shaft", [4, 4, 20]);
    must(ops.component.activateParent({}, meta(ops, "back to the hinge")));
    must(ops.component.activateParent({}, meta(ops, "back to the design")));
    must(ops.occurrence.copy({ component: "Hinge", translate: [50, 0, 0] }, meta(ops, "a second hinge")));
    const near = must(ops.read("inspect.clearance", { nearest: 1 })) as { nearest: Record<string, unknown> };
    expect(Object.keys(near.nearest).sort()).toEqual(["Shaft", "Shaft (Hinge:2/Pin:1)"]);
    const mesh = must(ops.read("file.save_mesh", { format: "3mf" })) as { bodies: { name: string; placement?: string }[] };
    expect(mesh.bodies.map((b) => b.placement)).toEqual(["Hinge:1/Pin:1", "Hinge:2/Pin:1"]);
  });

  // Value: protects=a saved intended contact excuses the pair it names, the first placements, and not a placed copy
  // running into either body, while a Combine excuses its bodies wherever they are placed (upstream interference.rs
  // Intents::why: a saved side matches the world name, a combine the body's own name too); fails_when=a copy that
  // collides reads "intended: declared" and the clash is waved through; why_new=the second review's red team; seam=
  // intentOf; no_claim=a contact saved by occurrence (NuoCAD saves bodies only).
  it("excuses a saved contact between the first placements only", () => {
    const ops = twoParts();
    must(ops.execute("assembly.intended_contact.add", { a: "BoxA", b: "BoxB", reason: "press fit" }, meta(ops, "A and B are meant to meet")));
    must(ops.occurrence.copy({ component: "B", transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] }, meta(ops, "a second B in the same place")));
    const r = must(ops.read("inspect.interference", {})) as { interferences: { a: string; b: string; intent: string }[] };
    const byPair = Object.fromEntries(r.interferences.map((h) => [[h.a, h.b].sort().join(" / "), h.intent]));
    expect(byPair).toEqual({ "BoxA / BoxB": "intended: declared (press fit)", "BoxA / BoxB (B:2)": "unintended", "BoxB / BoxB (B:2)": "unintended" });
  });

  // Value: protects=a requirement between two bodies holds only if it holds between every place of each, and its
  // verdict is the worst pair's; fails_when=only the first placement is measured, so a placed copy that collides passes
  // the requirement (and the export gate); why_new=pre-landing review (red team); seam=requirements.ts
  // evaluateRequirements over worldState; no_claim=naming one placement in a requirement.
  it("holds a requirement between every placement of its bodies", () => {
    const ops = twoParts();
    must(ops.occurrence.move({ occurrence: "B:1", translate: [100, 0, 0] }, meta(ops, "move B away")));
    const req = must(ops.requirement.noOverlap({ prose: "A and B never collide", a: "BoxA", b: "BoxB" }, meta(ops, "a requirement"))).requirement!;
    expect(req.status).toBe("pass");
    must(ops.occurrence.copy({ component: "B", transform: [1, 0, 0, 5, 0, 1, 0, 0, 0, 0, 1, 0] }, meta(ops, "a second B, into A")));
    const listed = (must(ops.read("requirement.list", {})) as { requirements: { status: string; why: string | null }[] }).requirements;
    expect(listed.map((r) => [r.status, r.why])).toEqual([["fail", "BoxA and BoxB (B:2) overlap by 500 mm³"]]);
  });

  // Value: protects=a requirement between two bodies of one part is measured within each copy of the part, not between
  // the pin of one copy and the bushing of another; fails_when=every place of a is paired with every place of b, and a
  // fit 0.1 mm wide fails against the copy 100 mm away; why_new=pre-landing review (pass 2); seam=worldBodies
  // sameCopy, requirements.ts; no_claim=bodies of two different parts (every pair, the test above).
  it("holds a fit between two bodies of one part within each of its copies", () => {
    const ops = new DesignOps(kernel, solver);
    must(ops.component.create({ name: "Hinge" }, meta(ops, "a part")));
    box(ops, "Pin", [10, 10, 10]);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch for the bushing")));
    must(ops.sketch.rectangleTwoPoint({ p0: [10.1, 0], p1: [20, 10] }, meta(ops, "its outline")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 10, name: "Bushing", operation: "new" }, meta(ops, "the bushing")));
    expect(must(ops.requirement.clearance({ prose: "the pin fits the bushing", a: "Pin", b: "Bushing", min_mm: 0.05, max_mm: 0.2 }, meta(ops, "a fit"))).requirement!.status).toBe("pass");
    must(ops.component.activateParent({}, meta(ops, "back to the design")));
    must(ops.occurrence.copy({ component: "Hinge", transform: [1, 0, 0, 100, 0, 1, 0, 0, 0, 0, 1, 0] }, meta(ops, "a second hinge")));
    const listed = (must(ops.read("requirement.list", {})) as { requirements: { status: string; why: string | null }[] }).requirements;
    expect(listed.map((r) => [r.status, r.why])).toEqual([["pass", null]]);
  });
});

describe("drawing and exporting placements (plan A1)", () => {
  /** A mutation through the app's runtime, as the UI sends it. */
  // The meshes the client holds: a snapshot sends only those it does not have yet.
  const held = new Map<string, Snapshot["meshes"][string]>();
  function mutate(rt: CadRuntime, call: OpCall, intent: string): Snapshot {
    const r = rt.handle({ kind: "mutate", mutation: { call, intent, expectedRevision: rt.ops.getState().revision } });
    if (r.kind !== "mutated" || !r.ok) throw new Error(`${intent}: ${JSON.stringify(r)}`);
    for (const [id, m] of Object.entries(r.snapshot.meshes)) held.set(id, m);
    return r.snapshot;
  }
  const xs = (positions: Float32Array) => {
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < positions.length; i += 3) (lo = Math.min(lo, positions[i]!)), (hi = Math.max(hi, positions[i]!));
    return [lo, hi];
  };

  // Value: protects=the app draws a component's body once per place, each mesh moved there, the first entry standing for
  // the body in lists, and its sketches at the component's place; fails_when=a placed copy is drawn at the origin, a
  // second entry lacks `placement`, or the sketch frame stays in the component's own frame; why_new=A1;
  // seam=runtime.ts views, placedSketches; no_claim=pixels (the demos' pictures).
  it("draws each placement's mesh where it stands, and the component's sketch at its place", () => {
    const rt = new CadRuntime(kernel, solver);
    mutate(rt, { op: "execute", id: "component.create", params: { name: "Bracket" } }, "a part");
    mutate(rt, { op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    mutate(rt, { op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [20, 10] } }, "an outline");
    mutate(rt, { op: "sketch.finish", params: {} }, "done");
    mutate(rt, { op: "solid.extrude", params: { distance: 5, name: "Block" } }, "a block");
    const snap = mutate(rt, { op: "execute", id: "occurrence.copy", params: { component: "Bracket", translate: [50, 0, 0] } }, "again");
    expect(snap.bodies.map((b) => [b.name, b.placement])).toEqual([["Block", undefined], ["Block", 1]]);
    expect(xs(held.get(snap.bodies[0]!.meshId)!.positions)).toEqual([0, 20]);
    expect(xs(held.get(snap.bodies[1]!.meshId)!.positions)).toEqual([50, 70]);
    // The same faces either way: a pick on the second names what a pick on the first does.
    expect(snap.bodies[1]!.faces.map((f) => f.ref)).toEqual(snap.bodies[0]!.faces.map((f) => f.ref));

    const moved = mutate(rt, { op: "execute", id: "occurrence.move", params: { occurrence: "Bracket:1", translate: [0, 0, 7], move_grounded: true } }, "lift the first");
    expect(moved.sketches[0]!.frame.origin).toEqual([0, 0, 7]);
    const first = held.get(moved.bodies[0]!.meshId)!;
    expect(Math.min(...Array.from(first.positions).filter((_, i) => i % 3 === 2))).toBe(7);
  });

  // Value: protects=a part placed many times (fasteners, a STEP assembly's repeated part) keeps its placed meshes
  // across snapshots, so an edit elsewhere sends none of them again; fails_when=the cache holds a fixed few places and
  // every snapshot past them makes and sends each placed mesh again; why_new=pre-landing review; seam=runtime.ts
  // placedMeshOf; no_claim=memory held for places moved away (the latest few past the live ones).
  it("keeps the meshes of a part placed twenty times when something else changes", () => {
    const rt = new CadRuntime(kernel, solver);
    mutate(rt, { op: "execute", id: "component.create", params: { name: "Bolt" } }, "a part");
    mutate(rt, { op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    mutate(rt, { op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [2, 2] } }, "an outline");
    mutate(rt, { op: "sketch.finish", params: {} }, "done");
    mutate(rt, { op: "solid.extrude", params: { distance: 8, name: "Shank" } }, "a shank");
    let snap: Snapshot | undefined;
    for (let k = 1; k < 20; k++) snap = mutate(rt, { op: "execute", id: "occurrence.copy", params: { component: "Bolt", translate: [5 * k, 0, 0] } }, `bolt ${k + 1}`);
    const before = snap!.bodies.map((b) => b.meshId);
    expect(before).toHaveLength(20);
    const after = mutate(rt, { op: "execute", id: "component.rename", params: { component: "Bolt", name: "Screw" } }, "a better name");
    expect(after.bodies.map((b) => b.meshId)).toEqual(before);
    expect(Object.keys(after.meshes)).toEqual([]);
  });

  // Value: protects=an STL or 3MF holds every placed copy of a body, moved where it stands (the print a person expects
  // from what the view shows); fails_when=export writes the definition once at the origin; why_new=A1;
  // seam=file.save_mesh placePrintMesh; no_claim=a 3MF component structure (objects are flat).
  it("writes every placement of a body into a mesh file", () => {
    const { ops } = bracket();
    must(ops.occurrence.copy({ component: "Bracket", translate: [50, 0, 0] }, meta(ops, "again")));
    const saved = must(ops.read("file.save_mesh", { format: "stl" })) as SavedMesh;
    expect(saved.bodies.map((b) => [b.name, b.placement])).toEqual([["Block", "Bracket:1"], ["Block", "Bracket:2"]]);
    expect(saved.triangles).toBe(24);
  });
});

describe("a placement inside a component placed twice (plan A1)", () => {
  // Value: protects=a placement whose parent stands in two places is read and activated only where `path` names it,
  // and component.activate.parent from there returns to that same place of the parent; fails_when=occurrence.properties
  // or component.activate silently picks the first place (a measure or a sketch frame at the wrong axle), or a path
  // ending at another occurrence is taken; why_new=the nested-assembly test reads world boxes only, no test sends
  // `path` or reaches the "give `path`" refusals; seam=none; no_claim=parent_path on occurrence.copy and .reparent.
  it("asks for `path`, then measures and activates the place it names and goes up to the same place", () => {
    const ops = new DesignOps(kernel, solver);
    const axle = must(ops.component.create({ name: "Axle" }, meta(ops, "the axle subassembly"))).component!;
    must(ops.component.create({ name: "Wheel", transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 1] }, meta(ops, "a wheel on it")));
    box(ops, "Tyre", [10, 10, 4]);
    must(ops.component.activateParent({}, meta(ops, "back to the axle")));
    must(ops.component.activateParent({}, meta(ops, "back to the design")));
    const second = must(ops.occurrence.copy({ component: "Axle", transform: [1, 0, 0, 0, 0, 1, 0, 50, 0, 0, 1, 0] }, meta(ops, "a second axle"))).occurrence!;
    const wheel = ops.getState().occurrences!.find((o) => o.name === "Wheel:1")!.id;

    expect(refused(ops.read("occurrence.properties", { occurrence: "Wheel:1" }), "BadParams").what).toMatch(/stands in 2 places.*`path`/);
    expect(refused(ops.component.activate({ component: "Wheel", occurrence: "Wheel:1" }, meta(ops, "which wheel?")), "BadParams").what).toMatch(/`path`/);
    refused(ops.read("occurrence.properties", { occurrence: "Wheel:1", path: [second] }), "BadParams");

    // The wheel on the second axle: 50 along y, 1 up.
    const at = [second, wheel];
    const p = occProps(ops, { occurrence: "Wheel:1", path: at });
    expect(p.path).toEqual(at);
    expect(p.placement.world.position).toEqual([0, 50, 1]);
    expect(p.total.bbox).toEqual({ min: [0, 50, 1], max: [10, 60, 5] });

    expect(must(ops.component.activate({ component: "Wheel", path: at }, meta(ops, "the second axle's wheel"))).active_path).toEqual(at);
    const up = must(ops.component.activateParent({}, meta(ops, "up to its axle")));
    expect([up.active, up.active_path]).toEqual([axle, [second]]);
  });

  // Value: protects=component.create's `parent_path` (upstream component.rs: "parent_path belongs to another
  // component") names the place of a parent standing twice where the new part is made, and the part is active there;
  // fails_when=a path of another component is taken silently, or the new part is active at the parent's first place;
  // why_new=pre-landing review: the key was checked for shape only and then dropped; seam=cadops createComponent;
  // no_claim=paths of components placed once (the default place is the only one).
  it("makes a part in the place of the parent `parent_path` names, and refuses a path of another component", () => {
    const ops = new DesignOps(kernel, solver);
    must(ops.component.create({ name: "Axle" }, meta(ops, "the axle subassembly")));
    must(ops.component.activateParent({}, meta(ops, "back to the design")));
    const second = must(ops.occurrence.copy({ component: "Axle", transform: [1, 0, 0, 0, 0, 1, 0, 50, 0, 0, 1, 0] }, meta(ops, "a second axle"))).occurrence!;
    const rev = ops.getState().revision;
    expect(refused(ops.component.create({ name: "Hub", parent: "Axle", parent_path: ["nope"] }, meta(ops, "a hub nowhere")), "BadParams").what).toMatch(/belongs to another component/);
    expect(refused(ops.component.create({ name: "Hub", parent: "root", parent_path: [second] }, meta(ops, "a hub in the design")), "BadParams").what).toMatch(/belongs to another component/);
    expect(ops.getState().revision).toBe(rev);
    must(ops.component.create({ name: "Hub", parent: "Axle", parent_path: [second] }, meta(ops, "a hub on the second axle")));
    const hub = ops.getState().occurrences!.find((o) => o.name === "Hub:1")!.id;
    expect(ops.activePath).toEqual([second, hub]);
  });
});

describe("the bill of materials of placed parts (plan A1 with L5)", () => {
  // Value: protects=assembly.bom counts a part once per placement, as upstream's walk over occurrences, a mirrored
  // opposite hand as a part of its own; fails_when=the list walks components and gives a part placed three times a count
  // of one; why_new=A1 met L5 (which read "a count is a number of components" until A1) in the merge of main;
  // seam=bom.ts Tree over the design's occurrences; no_claim=occurrence.bom_type (not ported).
  it("counts a part once per placement", () => {
    const { ops } = bracket();
    must(ops.component.activateParent({}, meta(ops, "back to the design")));
    must(ops.execute("component.metadata.set", { component: "Bracket", part_number: "BR-1" }, meta(ops, "its part number")));
    must(ops.occurrence.copy({ component: "Bracket", translate: [50, 0, 0] }, meta(ops, "a second bracket")));
    must(ops.occurrence.copy({ component: "Bracket", translate: [100, 0, 0] }, meta(ops, "a third")));
    const rows = (must(ops.read("assembly.bom", {})) as { rows: { part_number: string; count: number }[] }).rows;
    expect(rows.map((r) => [r.part_number, r.count])).toEqual([["BR-1", 3]]);
  });
});

describe("deleting a placed component (plan A1)", () => {
  // Value: protects=component.delete takes every placement of the component with it (its first, an occurrence.copy and
  // a mirror), retracts the steps that placed them, leaves nothing failing that would block an export, and undo brings
  // all three back; fails_when=a placement outlives its component (state lists an occurrence of nothing) or an
  // occurrence.copy is left on the path; why_new=replay.ts runComponentStep's delete gained the occurrence sweep in A1
  // and no test or session deletes a placed component; seam=none; no_claim=deleting the parent a copy sits in (the next tests).
  it("deletes every placement with the component, and undo restores them", () => {
    const ops = new DesignOps(kernel, solver);
    box(ops, "Base", [40, 40, 2]);
    must(ops.component.create({ name: "Bracket" }, meta(ops, "the bracket part")));
    box(ops, "Block");
    must(ops.component.activateParent({}, meta(ops, "back to the design")));
    must(ops.occurrence.copy({ component: "Bracket", translate: [50, 0, 0] }, meta(ops, "a second bracket")));
    must(ops.component.mirror({ components: ["Bracket:1"], plane: "YZ" }, meta(ops, "a mirrored one")));
    const names = () => (ops.getState().occurrences ?? []).map((o) => o.name);
    expect(names()).toEqual(["Bracket:1", "Bracket:2", "Bracket:3"]);

    must(ops.execute("component.delete", { component: "Bracket" }, meta(ops, "no bracket after all")));
    const st = ops.getState();
    expect(st.occurrences).toBeUndefined();
    expect(st.instances).toBeUndefined();
    expect(st.bodies.map((b) => b.name)).toEqual(["Base"]);
    expect(st.steps.filter((s) => s.command === "occurrence.copy").map((s) => s.status)).toEqual(["retracted", "retracted"]);
    expect(st.steps.filter((s) => s.status !== "ok" && s.status !== "retracted")).toEqual([]);
    expect((must(ops.read("file.export_step", {})) as ExportedStep).structure).toBe("flat");

    must(ops.edit.undo(meta(ops, "the bracket back")));
    expect(names()).toEqual(["Bracket:1", "Bracket:2", "Bracket:3"]);
    expect(ops.getState().steps.every((s) => s.status === "ok")).toBe(true);
  });

  // Value: protects=deleting a component keeps a component made inside it that is also placed outside it, with its
  // bodies and the placement outside, and moves it up to where the deleted one sat (upstream component_removal.rs
  // components_kept_by_outside_placements); fails_when=the delete sweeps every component made inside the target and so
  // takes a part the design still shows elsewhere; why_new=the second review's red team found the sweep took the
  // Bolt with the Frame; seam=none; no_claim=a part kept by a placement inside another kept part (the fixpoint).
  it("keeps a part made inside the deleted one that is also placed outside it", () => {
    const ops = new DesignOps(kernel, solver);
    must(ops.component.create({ name: "Frame" }, meta(ops, "the frame")));
    box(ops, "Rail");
    must(ops.component.create({ name: "Bolt" }, meta(ops, "a bolt made in the frame")));
    box(ops, "Shank", [4, 4, 20]);
    must(ops.component.activateParent({}, meta(ops, "back to the frame")));
    must(ops.component.activateParent({}, meta(ops, "back to the design")));
    must(ops.occurrence.copy({ component: "Bolt", parent: "root", translate: [60, 0, 0] }, meta(ops, "a bolt in the design")));
    const occ = () => (ops.getState().occurrences ?? []).map((o) => o.name);
    expect(occ()).toEqual(["Frame:1", "Bolt:1", "Bolt:2"]);

    must(ops.execute("component.delete", { component: "Frame" }, meta(ops, "no frame")));
    const st = ops.getState();
    expect(st.components!.map((c) => [c.name, c.parent])).toEqual([["Bolt", "root"]]);
    // The placement in the design is the one left, numbered again as the only one.
    expect(st.occurrences!.map((o) => [o.name, o.parent, o.transform[3]])).toEqual([["Bolt:1", "root", 60]]);
    expect(st.bodies.map((b) => b.name)).toEqual(["Shank"]);
    expect(st.steps.filter((s) => s.status !== "ok" && s.status !== "retracted")).toEqual([]);

    must(ops.edit.undo(meta(ops, "the frame back")));
    expect(occ()).toEqual(["Frame:1", "Bolt:1", "Bolt:2"]);
  });

  // Value: protects=a part moved out of the deleted one by occurrence.reparent stays as well; fails_when=the kept test
  // reads where the component was made and not where its placements are; why_new=reparent is the other way a
  // placement leaves the tree it was made in; seam=none; no_claim=none.
  it("keeps a part reparented out of the deleted one", () => {
    const ops = new DesignOps(kernel, solver);
    must(ops.component.create({ name: "Frame" }, meta(ops, "the frame")));
    box(ops, "Rail");
    must(ops.component.create({ name: "Bolt" }, meta(ops, "a bolt made in the frame")));
    box(ops, "Shank", [4, 4, 20]);
    must(ops.component.activateParent({}, meta(ops, "back to the frame")));
    must(ops.component.activateParent({}, meta(ops, "back to the design")));
    must(ops.occurrence.reparent({ occurrence: "Bolt:1", parent: "root" }, meta(ops, "the bolt into the design")));

    must(ops.execute("component.delete", { component: "Frame" }, meta(ops, "no frame")));
    const st = ops.getState();
    expect(st.components!.map((c) => [c.name, c.parent])).toEqual([["Bolt", "root"]]);
    expect((st.occurrences ?? []).map((o) => o.name)).toEqual(["Bolt:1"]);
    expect(st.bodies.map((b) => b.name)).toEqual(["Shank"]);
    expect(st.steps.filter((s) => s.status !== "ok" && s.status !== "retracted")).toEqual([]);
  });

  // Value: protects=a part whose first placement was reparented into the deleted one (which moves its definition there)
  // keeps its copy in the design; fails_when=the delete reads the definition's parent and takes the copy and its bodies;
  // why_new=the second review's red team (its probe's second case); seam=none; no_claim=none.
  it("keeps a copy in the design of a part reparented into the deleted one", () => {
    const ops = new DesignOps(kernel, solver);
    must(ops.component.create({ name: "Frame", parent: "root" }, meta(ops, "the frame")));
    must(ops.component.create({ name: "Bolt", parent: "root" }, meta(ops, "a bolt")));
    box(ops, "Shank", [4, 4, 20]);
    must(ops.component.activateParent({}, meta(ops, "back to the design")));
    must(ops.occurrence.copy({ component: "Bolt", translate: [60, 0, 0] }, meta(ops, "a second bolt")));
    must(ops.occurrence.reparent({ occurrence: "Bolt:1", parent: "Frame" }, meta(ops, "the first bolt into the frame")));

    must(ops.execute("component.delete", { component: "Frame" }, meta(ops, "no frame")));
    const st = ops.getState();
    expect(st.components!.map((c) => [c.name, c.parent])).toEqual([["Bolt", "root"]]);
    expect(st.occurrences!.map((o) => [o.name, o.parent, o.transform[3]])).toEqual([["Bolt:1", "root", 60]]);
    expect(st.bodies.map((b) => b.name)).toEqual(["Shank"]);
    expect(st.steps.filter((s) => s.status !== "ok" && s.status !== "retracted")).toEqual([]);
  });
});

describe("the Move dialog (plan A1)", () => {
  // Value: protects=the Move dialog's fields make the occurrence.move an agent would send (a turn in the parent's frame
  // about the placement's own origin, a world turn about the world's origin, move_grounded for a grounded placement,
  // a refusal text for empty or unreadable fields), its live preview draws the turned placement while nothing lands, and
  // OK lands it as an amend; fails_when=the dialog sends no origin (the bracket swings about the parent's origin),
  // drops move_grounded (OK refused on a grounded part), or the preview draws the committed place; why_new=no test
  // reaches occurrenceMove.ts or previews an occurrence command; seam=none; no_claim=the React rendering and the
  // Browser's context menu that opens the dialog.
  it("turns a placement about its own origin, previews the turn without landing it, and lands it on OK", () => {
    const rt = new CadRuntime(kernel, solver);
    const run = (call: OpCall, intent: string): Snapshot => {
      const r = rt.handle({ kind: "mutate", mutation: { call, intent, expectedRevision: rt.ops.getState().revision } });
      if (r.kind !== "mutated" || !r.ok) throw new Error(`${intent}: ${JSON.stringify(r)}`);
      return r.snapshot;
    };
    run({ op: "execute", id: "component.create", params: { name: "Bracket" } }, "a part");
    run({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    run({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [20, 10] } }, "an outline");
    run({ op: "sketch.finish", params: {} }, "done");
    run({ op: "solid.extrude", params: { distance: 5, name: "Block" } }, "a block");
    const before = run({ op: "execute", id: "occurrence.copy", params: { component: "Bracket", translate: [50, 0, 0] } }, "again");
    const o = before.state.occurrences![1]!;

    // The fields as the Browser's Move… opens them: the placement's origin in its parent.
    const d = newMoveOccurrence(o.id, o.name, [o.transform[3]!, o.transform[7]!, o.transform[11]!], o.grounded);
    expect(moveOccurrenceCall(d)).toBe("type a distance or an angle");
    expect(moveOccurrenceCall({ ...d, x: "ten" })).toBe("X must be a number");
    const call = moveOccurrenceCall({ ...d, angle: "90°" });
    expect(call).toEqual({ op: "execute", id: "occurrence.move", params: { occurrence: o.id, axis: [0, 0, 1], angle: "90 deg", origin: [50, 0, 0] } });
    expect(moveOccurrenceCall({ ...d, space: "world", angle: "90" })).toEqual({ op: "execute", id: "occurrence.move", params: { occurrence: o.id, space: "world", axis: [0, 0, 1], angle: "90 deg" } });
    expect(moveOccurrenceCall({ ...d, grounded: true, x: "5 mm" })).toEqual({ op: "execute", id: "occurrence.move", params: { occurrence: o.id, translate: [5, 0, 0], move_grounded: true } });
    if (typeof call === "string") throw new Error(call);

    // The live preview: the second block turned a quarter about its corner at x 50 (x 40..50, y 0..20); nothing landed.
    const revision = rt.ops.getState().revision;
    const p = rt.handle({ kind: "preview", call });
    if (p.kind !== "preview" || !p.ok) throw new Error(JSON.stringify(p));
    const shown = p.preview.meshes[p.preview.bodies.find((b) => b.placement === 1)!.meshId]!;
    const range = (axis: number) => {
      const v = Array.from(shown.positions).filter((_, i) => i % 3 === axis);
      return [Math.min(...v), Math.max(...v)];
    };
    expectClose([...range(0), ...range(1)], [40, 50, 0, 20], 1e-4);
    expect(rt.ops.getState().revision).toBe(revision);
    expect(rt.ops.getState().occurrences![1]!.transform).toEqual([1, 0, 0, 50, 0, 1, 0, 0, 0, 0, 1, 0]);

    // OK: the move amends the placing entry, no step is added.
    const after = run(call, `move ${o.name}`);
    expect(after.state.occurrences![1]!.transform).toEqual([0, -1, 0, 50, 1, 0, 0, 0, 0, 0, 1, 0]);
    expect(after.state.steps.length).toBe(before.state.steps.length);
  });
});

describe("the app's command line and search box (plan A1)", () => {
  // Value: protects=every occurrence command can be run from the app's command line and S box, as from the browser's
  // Placements menu; fails_when=a command is left out of src/ui/commands.ts IMPLEMENTED, which refuses it there as
  // "not ported" while the core runs it (A1 shipped so once); why_new=the core tests call ops directly; seam=none;
  // no_claim=the browser menu's own calls (rendered UI, checked by hand 2026-12-20).
  it("offers every occurrence command", () => {
    expect(Object.keys(OCCURRENCE_KEYS).filter((id) => !IMPLEMENTED.has(id))).toEqual([]);
    expect(IMPLEMENTED.has("occurrence.properties")).toBe(true);
  });
});

describe("mp:code-review fixes for occurrences (plan A1)", () => {
  it("accepts 4×4 and nested 3×4 transform matrices on component.create and occurrence.copy, and paste_new by occurrence alone", () => {
    const ops = new DesignOps(kernel, solver);
    const mat4x4 = [1, 0, 0, 10, 0, 1, 0, 20, 0, 0, 1, 30, 0, 0, 0, 1];
    const nested3x4 = [[1, 0, 0, 40], [0, 1, 0, 0], [0, 0, 1, 0]];
    const c = must(ops.component.create({ name: "Bracket", transform: mat4x4 }, meta(ops, "4x4 create")));
    box(ops, "Block", [10, 10, 5]);
    const copy = must(ops.occurrence.copy({ component: c.component!, transform: nested3x4 }, meta(ops, "nested 3x4 copy")));
    expect(ops.getState().occurrences!.find((o) => o.id === c.component!)!.transform).toEqual([1, 0, 0, 10, 0, 1, 0, 20, 0, 0, 1, 30]);
    expect(ops.getState().occurrences!.find((o) => o.id === copy.occurrence)!.transform).toEqual([1, 0, 0, 40, 0, 1, 0, 0, 0, 0, 1, 0]);
    // paste_new with occurrence alone (no component param).
    const pasted = must(ops.component.pasteNew({ occurrence: copy.occurrence, translate: [0, 25, 0] }, meta(ops, "paste by occurrence")));
    expect(pasted.placements).toHaveLength(1);
    expect(ops.getState().components!.map((x) => x.name)).toContain("Bracket (copy)");
  });

  it("refuses opposite_hand mirror of a subassembly, follows moved bodies in mirror.body, and mirrors pairwise-symmetric multi-body parts", () => {
    const ops = new DesignOps(kernel, solver);
    // 1. Subassembly refused for opposite_hand.
    const sub = must(ops.component.create({ name: "Sub" }, meta(ops, "subassembly"))).component!;
    must(ops.component.create({ name: "Leaf", parent: sub }, meta(ops, "leaf")));
    box(ops, "LeafBody", [10, 10, 5]);
    must(ops.component.activate({ component: "root" }, meta(ops, "root")));
    expect(refused(ops.component.mirror({ components: [sub], plane: "YZ", as: "opposite_hand" }, meta(ops, "mirror sub")), "BadParams").what).toMatch(/nested placements/);

    // 2. Pairwise-symmetric multi-body component (neither body is self-symmetric about X=15) succeeds as instance mirror.
    const pair = must(ops.component.create({ name: "Pair" }, meta(ops, "pair"))).component!;
    for (const [name, x0] of [["Left", 0], ["Right", 20]] as const) {
      must(ops.sketch.create({ plane: "XY" }, meta(ops, `sketch ${name}`)));
      must(ops.sketch.rectangleTwoPoint({ p0: [x0, 0], p1: [x0 + 10, 10] }, meta(ops, `rect ${name}`)));
      must(ops.sketch.finish({}, meta(ops, "done")));
      must(ops.solid.extrude({ distance: 5, name }, meta(ops, `extrude ${name}`)));
    }
    const inst = must(ops.component.mirror({ components: [pair], plane: "YZ" }, meta(ops, "mirror pair")));
    expect(inst.placements?.[0]?.as).toBe("instance");

    // 3. Body moved into a component via component.from_bodies still follows later edits in its mirror.
    must(ops.component.activate({ component: "root" }, meta(ops, "root")));
    const madeBox = box(ops, "Moved", [20, 10, 5]);
    must(ops.component.fromBodies({ bodies: ["Moved"] }, meta(ops, "wrap moved")));
    const wrapped = ops.getState().components!.find((c) => c.name === "Moved")!.id;
    const mir = must(ops.component.mirror({ components: [wrapped], plane: "YZ", as: "opposite_hand" }, meta(ops, "mirror moved")));
    const mirComp = mir.placements![0]!.component;
    const volBefore = (must(ops.read("component.properties", { component: mirComp })) as { total: { volume_mm3: number } }).total.volume_mm3;
    expect(volBefore).toBeCloseTo(1000, 1);
    // Edit the source extrude distance -> mirror follows!
    must(ops.amend(madeBox.feature, { distance: 10 }, meta(ops, "taller")));
    const volAfter = (must(ops.read("component.properties", { component: mirComp })) as { total: { volume_mm3: number } }).total.volume_mm3;
    expect(volAfter).toBeCloseTo(2000, 1);
  });

  it("allows deleting a parent when a kept child had a body transferred out, requires path on multi-placed parents, and validates parent_path", () => {
    const ops = new DesignOps(kernel, solver);
    const frame = must(ops.component.create({ name: "Frame" }, meta(ops, "frame"))).component!;
    const bolt = must(ops.component.create({ name: "Bolt", parent: frame }, meta(ops, "bolt"))).component!;
    box(ops, "Shank", [4, 4, 10]);
    // Place Bolt outside Frame too so Bolt is kept when Frame is deleted.
    must(ops.component.activate({ component: "root" }, meta(ops, "root")));
    const outside = must(ops.occurrence.copy({ component: bolt, parent: "root", translate: [30, 0, 0] }, meta(ops, "bolt outside")));
    // Transfer Shank out of Bolt to root; Bolt is kept, so deleting Frame must NOT be blocked by Bolt's transferred body.
    must(ops.occurrence.move({ occurrence: outside.occurrence!, to: { position: [0, 0, 0] } }, meta(ops, "align")));
    must(ops.component.activate({ component: bolt }, meta(ops, "bolt")));
    must(ops.component.create({ name: "Spare", parent: "root" }, meta(ops, "spare")));
    must(ops.component.delete({ component: frame }, meta(ops, "delete frame")));
    expect(ops.getState().components!.some((c) => c.id === bolt)).toBe(true);

    // Multi-placed parent requires path for world move / in_place copy / reparent / mirror, and validates parent_path.
    const ops2 = new DesignOps(kernel, solver);
    const axle = must(ops2.component.create({ name: "Axle" }, meta(ops2, "axle"))).component!;
    const wheel = must(ops2.component.create({ name: "Wheel", parent: axle }, meta(ops2, "wheel"))).component!;
    box(ops2, "Rim", [10, 10, 5]);
    must(ops2.component.activate({ component: "root" }, meta(ops2, "root")));
    const axle2 = must(ops2.occurrence.copy({ component: axle, translate: [50, 0, 0] }, meta(ops2, "second axle"))).occurrence!;
    expect(refused(ops2.occurrence.move({ occurrence: wheel, space: "world", translate: [1, 0, 0] }, meta(ops2, "world move")), "BadParams").what).toMatch(/`path`/);
    expect(refused(ops2.occurrence.copy({ occurrence: wheel, in_place: true }, meta(ops2, "in_place copy")), "BadParams").what).toMatch(/`path`/);
    expect(refused(ops2.occurrence.reparent({ occurrence: wheel, parent: "root" }, meta(ops2, "reparent")), "BadParams").what).toMatch(/`path`/);
    expect(refused(ops2.occurrence.copy({ component: axle, parent: "root", parent_path: [axle2] }, meta(ops2, "bad parent_path")), "BadParams").what).toMatch(/parent_path/);
  });

  it("clips long paste_new names, guards direct amend on occurrence.copy, and restores activePath on activate retry", () => {
    const ops = new DesignOps(kernel, solver);
    const longName = "A".repeat(126);
    const c = must(ops.component.create({ name: longName }, meta(ops, "long name"))).component!;
    box(ops, "B", [10, 10, 5]);
    const pasted = must(ops.component.pasteNew({ component: c }, meta(ops, "paste long")));
    const pastedName = ops.getState().components!.find((x) => x.id === pasted.feature)!.name;
    expect(pastedName.length).toBeLessThanOrEqual(128);
    expect(pastedName.endsWith(" (copy)")).toBe(true);

    // Direct amend on occurrence.copy refuses unstored keys (even when transform is absent), component swap, and cycles.
    const copy = must(ops.occurrence.copy({ component: c }, meta(ops, "copy"))).occurrence!;
    expect(refused(ops.amend(copy, { translate: [1, 0, 0] }, meta(ops, "amend translate")), "BadParams").what).toMatch(/not stored/);
    expect(refused(ops.amend(copy, { component: pasted.feature }, meta(ops, "amend comp")), "BadParams").what).toMatch(/unchanged/);
    expect(refused(ops.amend(copy, { parent: c }, meta(ops, "amend cycle")), "BadParams").what).toMatch(/contain itself/);

    // Idempotent retry of component.activate restores activePath.
    const actMeta = meta(ops, "activate copy");
    const first = must(ops.component.activate({ component: c, occurrence: copy }, actMeta));
    expect(first.active_path).toEqual([copy]);
    must(ops.component.activate({ component: "root" }, meta(ops, "back to root")));
    expect(ops.activePath).toEqual([]);
    const retry = must(ops.component.activate({ component: c, occurrence: copy }, actMeta));
    expect(retry.active_path).toEqual([copy]);
    expect(ops.activePath).toEqual([copy]);
  });
});
