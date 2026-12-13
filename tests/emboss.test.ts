// solid.emboss (upstream crates/engine/src/cmd/features_more.rs emboss, crates/doc/src/eval_more.rs Emboss and
// crates/feature-plastic/src/emboss.rs emboss_project_pieces at 0d753a903ace19a2d8c0ddee6f98d845df70b223), called through
// PilotCadOps as an agent calls it. The cases and their volumes are upstream's (crates/engine/src/cmd/features_more_tests.rs:
// emboss_and_deboss_on_a_face, emboss_on_a_face_refuses_a_profile_off_it_and_leaves_the_design,
// emboss_with_no_face_raises_a_profile_on_a_flat_top_with_rounded_edges, ..._on_a_pocket_floor_with_rounded_inside_corners,
// emboss_offsets_shift_the_profiles, emboss_angle_turns_the_profiles_about_their_middle,
// emboss_offsets_are_not_turned_with_the_profiles, an_emboss_that_changes_nothing_says_so,
// an_emboss_apart_from_its_body_says_it_left_two_pieces); the cylinder ones are pinned as refusals (not ported yet).

import { describe, expect, it, vi } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import type { OpResult } from "../src/ops/cadops.js";
import { box, kernel, meta, must, refused, solver } from "./support.js";

const REL = 1e-6;
const close = (got: number, want: number, rel = REL) => expect(Math.abs(got - want)).toBeLessThanOrEqual(rel * Math.max(1, Math.abs(want)));
const volumeOf = (ops: PilotCadOps, name: string) => ops.getState().bodies.find((b) => b.name === name)!.measures.volume_mm3;
const centerOf = (ops: PilotCadOps, name: string) => ops.getState().bodies.find((b) => b.name === name)!.measures.center_of_mass;
const emboss = (ops: PilotCadOps, params: Record<string, unknown>, intent = "emboss") => ops.execute("solid.emboss", params, meta(ops, intent));

/** Upstream block_logo: the box Block, 40 × 30 × 10, and the sketch Logo on its top with one rectangle p0..p1. `onFace`
 *  puts the sketch on the top face (as emboss_and_deboss_on_a_face does); otherwise on an explicit plane at z 10. */
function blockLogo(p0: [number, number] = [5, 5], p1: [number, number] = [15, 15], onFace = true) {
  const ops = new PilotCadOps(kernel, solver);
  const block = box(ops, { p1: [40, 30], distance: 10, name: "Block" }).extrude;
  const plane = onFace ? { face: { step: block.feature, role: "top" } } : { origin: [0, 0, 10], x_dir: [1, 0, 0], y_dir: [0, 1, 0] };
  const logo = must(ops.sketch.create({ plane, name: "Logo" } as never, meta(ops, "the logo's sketch")));
  const rect = must(ops.sketch.rectangleTwoPoint({ p0, p1 }, meta(ops, "the logo")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  return { ops, block, logo, rect };
}

/** A rectangle sketch on an explicit plane at height z (x and y along the world's). */
function label(ops: PilotCadOps, z: number, p0: [number, number], p1: [number, number], name = "Label") {
  const s = must(ops.sketch.create({ plane: { origin: [0, 0, z], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, name } as never, meta(ops, "the label's sketch")));
  must(ops.sketch.rectangleTwoPoint({ p0, p1 }, meta(ops, "the label")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  return s;
}

/** Upstream's plate 60 × 40 × 10 centred on the origin with its four top edges rounded r 2. */
function roundedPlate() {
  const ops = new PilotCadOps(kernel, solver);
  const plate = box(ops, { p0: [-30, -20], p1: [30, 20], distance: 10, name: "Plate" }).extrude;
  const round = must(ops.solid.fillet({ edges: ["l1", "l2", "l3", "l4"].map((l) => ({ step: plate.feature, role: `side:${l}|top` })), radius: 2 }, meta(ops, "round the top edges")));
  expect(round.evaluation.status).toBe("ok");
  return { ops, plate, round };
}

const landed = (r: OpResult) => expect(r.evaluation.status).toBe("ok");
const embossSteps = (ops: PilotCadOps) => ops.getState().steps.filter((s) => s.command === "solid.emboss");

describe("solid.emboss", () => {
  // Value: protects=upstream emboss_and_deboss_on_a_face: with no face a 10 × 10 square on the box's top is raised 2
  // (+200) or sunk 3 (−300), and an unknown mode is refused; fails_when=the prism goes the wrong way, a deboss joins, or a
  // mode outside emboss/deboss lands; why_new=new command; seam=replay emboss (no face), extrudeScope, applyTool;
  // no_claim=the face-picked path (next tests).
  it("embosses and debosses a profile on a face (upstream emboss_and_deboss_on_a_face)", () => {
    const { ops, logo } = blockLogo();
    landed(must(emboss(ops, { sketch: logo.feature, depth: 2 })));
    close(volumeOf(ops, "Block"), 12000 + 200);
    must(ops.edit.undo(meta(ops, "undo")));
    const sunk = must(emboss(ops, { sketch: logo.feature, depth: 3, mode: "deboss" }));
    landed(sunk);
    expect(sunk.warnings).toEqual([]);
    close(volumeOf(ops, "Block"), 12000 - 300);
    expect(refused(emboss(ops, { sketch: logo.feature, depth: 1, mode: "sideways" }), "BadParams").context["pointer"]).toBe("/mode");
  });

  // Value: protects=upstream emboss_project_pieces on a picked flat face: the profile's prism cut to the face's slab is
  // raised or sunk by depth, the same volumes as without a face, and the step records the face by role and its body by
  // maker; fails_when=the slab is built on the wrong side, the overlap is left in the volume, or the face is recorded by
  // index; why_new=new command; seam=GeometryKernel.faceSlab, replay embossOnFace, cadops embossFace; no_claim=curved faces.
  it("embosses and debosses onto a picked flat face", () => {
    for (const [mode, depth, want] of [["emboss", 2, 12200], ["deboss", 3, 11700]] as const) {
      const { ops, block, logo } = blockLogo();
      const top = ops.getState().steps.find((s) => s.stepId === block.feature)!.topology!.faces.find((f) => f.role === "top")!;
      const r = must(emboss(ops, { sketch: logo.feature, depth, mode, face: { step: block.feature, index: top.index } }));
      landed(r);
      close(volumeOf(ops, "Block"), want);
      const op = ops.entries().map((e) => e.entry).find((e) => e.kind === "op" && e.stepId === r.feature);
      expect(op).toMatchObject({ params: { face: { step: block.feature, role: "top" } } });
    }
  });

  // Value: protects=a second emboss on a face the first one covers the middle of: the face a role names is read at a point
  // inside it as its step built it, which the first emboss now covers, so the one face of the body in that plane is taken
  // instead (two there stay a conflict); fails_when=the second emboss is refused as if the face were gone;
  // why_new=found recording the emboss session; seam=replay locateFace; no_claim=a face split in two.
  it("embosses twice on one face, the first covering the point read inside it", () => {
    const { ops, block, logo } = blockLogo([15, 10], [25, 20], false);
    landed(must(emboss(ops, { sketch: logo.feature, depth: 1, face: { step: block.feature, role: "top" } })));
    const second = label(ops, 10, [30, 5], [36, 25], "Second").feature;
    landed(must(emboss(ops, { sketch: second, depth: 1, face: { step: block.feature, role: "top" } })));
    close(volumeOf(ops, "Block"), 12000 + 100 + 120);
  });

  // Value: protects=upstream emboss_on_a_face_refuses_a_profile_off_it_and_leaves_the_design: one of two squares beside
  // the face refuses the whole emboss with upstream's words, and nothing lands; fails_when=the square on the face is
  // raised alone, or a failed step is logged; why_new=new command; seam=replay embossOnFace's lump count, cadops trial;
  // no_claim=tangent rings (not ported).
  it("refuses a profile off the face and leaves the design", () => {
    const ops = new PilotCadOps(kernel, solver);
    const block = box(ops, { p1: [40, 40], distance: 20, name: "Block" }).extrude;
    const marks = must(ops.sketch.create({ plane: { origin: [0, 0, 30], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, name: "Marks" } as never, meta(ops, "marks")));
    must(ops.sketch.rectangleTwoPoint({ p0: [10, 10], p1: [15, 15] }, meta(ops, "on the top")));
    must(ops.sketch.rectangleTwoPoint({ p0: [50, 10], p1: [55, 15] }, meta(ops, "beside it")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const revision = ops.revision;
    const e = refused(emboss(ops, { sketch: marks.feature, profiles: "all", depth: 1, face: { step: block.feature, role: "top" } }), "BadParams");
    expect(e.what).toContain("not fitting the selected target face");
    expect(e.what).toContain("profile 2 of 2 lies off it");
    expect(ops.revision).toBe(revision);
    expect(embossSteps(ops)).toEqual([]);
    close(volumeOf(ops, "Block"), 32000);
  });

  // Value: protects=upstream #21195 (emboss_with_no_face_raises_a_profile_on_a_flat_top_with_rounded_edges): the rounds of a
  // flat top are cylinders tangent to the sketch's plane, yet a profile on the flat top is raised from it (+600) with or
  // without the top picked, not refused as a cylinder wrap; fails_when=the tangent-wall check ignores the flat face that
  // holds the profile; why_new=new command; seam=replay refuseTangentWalls, flatFaceHolds; no_claim=the wrap itself.
  it("raises a profile on a flat top with rounded edges, with or without the face", () => {
    for (const face of ["none", "extrude", "fillet"] as const) {
      const { ops, plate, round } = roundedPlate();
      const sketch = label(ops, 10, [-10, -15], [10, 15]).feature;
      const before = volumeOf(ops, "Plate");
      // The top as the plate's extrude names it, or as the fillet does (it keeps the role of a face it trims).
      const step = face === "fillet" ? round.feature : plate.feature;
      landed(must(emboss(ops, { sketch, depth: 1, ...(face !== "none" ? { face: { step, role: "top" } } : {}) })));
      close(volumeOf(ops, "Plate") - before, 600);
    }
  });

  // Value: protects=upstream emboss_with_no_face_raises_a_profile_on_a_pocket_floor_with_rounded_inside_corners: the rounds
  // of a pocket floor touch its plane from above and do not refuse a profile on the floor (+16 × 12); fails_when=as the
  // flat-top case; why_new=new command; seam=as above; no_claim=none beyond protects.
  it("raises a profile on a pocket floor with rounded inside corners", () => {
    const ops = new PilotCadOps(kernel, solver);
    const tray = box(ops, { p0: [-30, -20], p1: [30, 20], distance: 20, name: "Tray" }).extrude;
    must(ops.sketch.create({ plane: { face: { step: tray.feature, role: "top" } } }, meta(ops, "the pocket's sketch")));
    must(ops.sketch.rectangleTwoPoint({ p0: [-20, -12], p1: [20, 12] }, meta(ops, "the pocket")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const pocket = must(ops.solid.extrude({ distance: 10, direction: "negative", operation: "cut", targets: ["Tray"] } as never, meta(ops, "the pocket")));
    landed(pocket);
    // The floor's four edges: the pocket's bottom with each of its sides.
    const floor = pocket.edges!.filter((e) => e.role.startsWith(`${tray.feature}:${pocket.feature}:bottom|`));
    expect(floor.length).toBe(4);
    landed(must(ops.solid.fillet({ edges: floor.map((e) => ({ step: pocket.feature, role: e.role })), radius: 2 }, meta(ops, "round the floor's edges"))));
    const sketch = label(ops, 10, [-8, -6], [8, 6]).feature;
    const before = volumeOf(ops, "Tray");
    landed(must(emboss(ops, { sketch, depth: 1 })));
    close(volumeOf(ops, "Tray") - before, 16 * 12);
  });

  // Value: protects=upstream emboss_offsets_shift_the_profiles and emboss_offsets_give_what_moving_the_text_in_its_sketch_
  // gives: offsets shift the profiles along the sketch's x and y, on a face and without one, and give the solid the square
  // drawn there gives; fails_when=offsets are ignored or applied in world axes of another plane; why_new=new command;
  // seam=emboss.ts placeProfiles; no_claim=expressions (not ported).
  it("shifts the profiles by the offsets, as drawing them there does", () => {
    for (const face of [true, false]) {
      const shifted = blockLogo([5, 5], [15, 15], false);
      const faceRef = face ? { face: { step: shifted.block.feature, role: "top" } } : {};
      landed(must(emboss(shifted.ops, { sketch: shifted.logo.feature, depth: 2, offset_x: 10, offset_y: 5, ...faceRef })));
      const drawn = blockLogo([15, 10], [25, 20], false);
      landed(must(emboss(drawn.ops, { sketch: drawn.logo.feature, depth: 2, ...(face ? { face: { step: drawn.block.feature, role: "top" } } : {}) })));
      close(volumeOf(shifted.ops, "Block"), 12200);
      close(volumeOf(drawn.ops, "Block"), 12200);
      centerOf(shifted.ops, "Block").forEach((c, i) => expect(c).toBeCloseTo(centerOf(drawn.ops, "Block")[i]!, 6));
    }
  });

  // Value: protects=upstream emboss_angle_turns_the_profiles_about_their_middle and emboss_offsets_are_not_turned_with_the_
  // profiles: the angle (degrees) turns the profiles counter-clockwise about the middle of their bounds, and the offsets
  // run along the sketch's x and y whatever the angle; fails_when=the turn is about the origin, clockwise, or turns the
  // offsets; why_new=new command; seam=emboss.ts profilesMiddle and placeProfiles; no_claim=unit strings ("90 deg").
  it("turns the profiles about their middle, and does not turn the offsets", () => {
    // A 20 × 6 bar about (20, 13) turned 90°: x 17..23, y 3..23; shifted 5 along x: x 22..28.
    const turned = blockLogo([10, 10], [30, 16], false);
    landed(must(emboss(turned.ops, { sketch: turned.logo.feature, depth: 2, angle: 90, offset_x: 5 })));
    const drawn = blockLogo([22, 3], [28, 23], false);
    landed(must(emboss(drawn.ops, { sketch: drawn.logo.feature, depth: 2 })));
    close(volumeOf(turned.ops, "Block"), 12000 + 240);
    centerOf(turned.ops, "Block").forEach((c, i) => expect(c).toBeCloseTo(centerOf(drawn.ops, "Block")[i]!, 6));
    // Turned 30° on the face: the volume is the bar's, and its middle stays (the centre of mass of box and bar).
    const tilted = blockLogo([10, 10], [30, 16], false);
    landed(must(emboss(tilted.ops, { sketch: tilted.logo.feature, depth: 2, angle: 30, face: { step: tilted.block.feature, role: "top" } })));
    close(volumeOf(tilted.ops, "Block"), 12000 + 240);
    const plain = blockLogo([10, 10], [30, 16], false);
    landed(must(emboss(plain.ops, { sketch: plain.logo.feature, depth: 2 })));
    centerOf(tilted.ops, "Block").forEach((c, i) => expect(c).toBeCloseTo(centerOf(plain.ops, "Block")[i]!, 6));
  });

  // Value: protects=upstream an_emboss_that_changes_nothing_says_so and an_emboss_apart_from_its_body_says_it_left_two_pieces:
  // a deboss that misses says it changed nothing, an emboss apart from its target says the target is now in 2 pieces with
  // no New Body hint; fails_when=the warnings are lost or take the extrude's wording; why_new=new command;
  // seam=replay applyTool's emboss wording; no_claim=sheet metal (upstream's fixture is a flange, here a box).
  it("warns when it changes nothing, and when it leaves a body in pieces", () => {
    const { ops } = blockLogo([10, 10], [20, 20], false);
    const below = label(ops, -5, [10, 10], [20, 20], "Below").feature;
    const missed = must(emboss(ops, { sketch: below, depth: 0.6, mode: "deboss" }));
    landed(missed);
    expect(missed.warnings.join("\n")).toContain("the deboss changed nothing");
    expect(missed.changed_bodies).toEqual([]);
    close(volumeOf(ops, "Block"), 12000);

    const two = new PilotCadOps(kernel, solver);
    box(two, { p1: [20, 20], distance: 20, name: "A" });
    box(two, { p0: [40, 0], p1: [60, 20], distance: 20, name: "B" });
    const logo = label(two, 20, [45, 5], [55, 15], "Logo").feature;
    const apart = must(emboss(two, { sketch: logo, depth: 1, targets: ["A"] }));
    landed(apart);
    const w = apart.warnings.join("\n");
    expect(w).toContain("the joined piece doesn't touch `A`, so `A` is now in 2 separate pieces");
    expect(w).not.toContain("New Body");
    close(volumeOf(two, "A"), 8100);
    close(volumeOf(two, "B"), 8000);
    must(two.edit.undo(meta(two, "undo")));
    const sunk = must(emboss(two, { sketch: logo, depth: 1, mode: "deboss", targets: ["A"] }));
    expect(sunk.warnings.join("\n")).toContain("deboss changed nothing");
    expect(sunk.warnings.join("\n")).not.toContain("separate pieces");
  });

  // Value: protects=the not-ported line: a picked curved face (a round) and a no-face sketch tangent to a cylinder wall the
  // profiles reach (upstream wraps them round it: emboss_on_a_tangent_plane_beside_a_drilled_wall_wraps_round_it_not_raised_flat)
  // are refused as not ported, and nothing lands; fails_when=a flat block is raised beside the wall where upstream wraps,
  // or a curved face is projected badly; why_new=new command; seam=replay refuseTangentWalls, embossOnFace, NotPorted;
  // no_claim=the cylinder wrap itself (TODOS.md).
  it("refuses a curved face and a cylinder wrap as not ported", () => {
    const can = new PilotCadOps(kernel, solver);
    must(can.sketch.create({ plane: "XY" }, meta(can, "the can's sketch")));
    must(can.sketch.circleCenter({ center: [0, 0], radius: 20 }, meta(can, "the can")));
    must(can.sketch.finish({}, meta(can, "done")));
    const made = must(can.solid.extrude({ distance: 40, name: "Can" }, meta(can, "the can")));
    landed(made);
    const sketch = must(can.sketch.create({ plane: { origin: [0, 20, 0], x_dir: [-1, 0, 0], y_dir: [0, 0, 1] }, name: "Label" } as never, meta(can, "tangent to the wall"))).feature;
    must(can.sketch.rectangleTwoPoint({ p0: [-5, 15], p1: [5, 25] }, meta(can, "the label")));
    must(can.sketch.finish({}, meta(can, "done")));
    const revision = can.revision;
    const wall = refused(emboss(can, { sketch, depth: 1, face: { step: made.feature, role: "side:c1" } }), "BadParams");
    expect(wall.what).toMatch(/curved: an emboss onto a curved face .* is not ported yet/);
    const wrap = refused(emboss(can, { sketch, depth: 1 }), "BadParams");
    expect(wrap.what).toMatch(/tangent to a cylinder wall of Can.*not ported yet/);
    expect([wall.context["cause"], wrap.context["cause"]]).toEqual(["not_ported", "not_ported"]);
    expect(embossSteps(can)).toEqual([]);
    expect(can.revision).toBe(revision);
  });

  // Value: protects=the typed refusals: no body, a face on another body than its targets, a face of a step after the
  // emboss on amend, a face of a step that made no body, and the hostile numbers; fails_when=a refusal lands a step;
  // why_new=new command; seam=cadops emboss, embossFace, paramsError; no_claim=hostile-params.test.ts's seeds.
  it("refuses what it cannot build", () => {
    const empty = new PilotCadOps(kernel, solver);
    const alone = label(empty, 0, [0, 0], [10, 10]).feature;
    refused(emboss(empty, { sketch: alone, depth: 1 }), "Disabled");
    const { ops, block, logo } = blockLogo();
    const other = box(ops, { p0: [60, 0], p1: [80, 20], distance: 10, name: "Other" }).extrude;
    expect(refused(emboss(ops, { sketch: logo.feature, depth: 1, face: { step: block.feature, role: "top" }, targets: ["Other"] }), "BadParams").context["pointer"]).toBe("/targets");
    refused(emboss(ops, { sketch: logo.feature, depth: 1, face: { step: logo.feature, role: "top" } }), "UnresolvedReference");
    refused(emboss(ops, { sketch: logo.feature, depth: 1, face: { step: block.feature, role: "nope" } }), "UnresolvedReference");
    for (const [k, v] of [["depth", 0], ["depth", -1], ["offset_x", Number.NaN], ["angle", 1e9], ["face", { step: block.feature }], ["targets", []]] as const) {
      expect(refused(emboss(ops, { sketch: logo.feature, depth: 1, [k]: v }), "BadParams").context["pointer"]).toBe(`/${k}`);
    }
    expect(embossSteps(ops)).toEqual([]);
    const r = must(emboss(ops, { sketch: logo.feature, depth: 1, face: { step: block.feature, role: "top" } }));
    landed(r);
    close(volumeOf(ops, "Other"), 4000);
    // An amend is not tried first (as an extrude's is not): moved onto Other's top, off the logo, the step fails with
    // upstream's words and keeps the design as it was before it.
    const off = must(ops.amend(r.feature, { face: { step: other.feature, role: "top" }, targets: ["Other"] }, meta(ops, "onto Other")));
    expect(off.evaluation.status).toBe("failed");
    expect(off.evaluation.error!.what).toContain("profile 1 of 1 lies off it");
    must(ops.edit.undo(meta(ops, "undo")));
    const later = box(ops, { p0: [0, 40], p1: [10, 50], distance: 5, name: "Later" }).extrude;
    expect(refused(ops.amend(r.feature, { face: { step: later.feature, role: "top" } }, meta(ops, "a later face")), "BadParams").context["pointer"]).toBe("/face");
  });

  // Value: protects=guide §10 and the owner's rename rule: an emboss follows an amend of its sketch and of its body's
  // step, survives a rename of its body (bound by maker), its own amend (depth, mode) rebuilds, and a fresh replay of the
  // log gives the same volume; fails_when=the memo keeps an old shape, the rename fails the step, or the log is not
  // enough to replay it; why_new=new command; seam=cadops amendDecision, replay emboss's memo key, PilotCadOps.fromEntries;
  // no_claim=upstream, which binds by name.
  it("follows amends and renames, and replays from the log", () => {
    const { ops, block, logo, rect } = blockLogo();
    const r = must(emboss(ops, { sketch: logo.feature, depth: 2, face: { step: block.feature, role: "top" }, targets: ["Block"] }));
    landed(r);
    close(volumeOf(ops, "Block"), 12200);
    must(ops.amend(block.feature, { name: "Base" }, meta(ops, "rename")));
    expect(ops.getState().steps.find((s) => s.stepId === r.feature)!.status).toBe("ok");
    close(volumeOf(ops, "Base"), 12200);
    must(ops.amend(r.feature, { depth: 3, mode: "deboss" }, meta(ops, "sink it")));
    close(volumeOf(ops, "Base"), 11700);
    must(ops.amend(block.feature, { distance: 20 }, meta(ops, "a taller block")));
    close(volumeOf(ops, "Base"), 24000 - 300);
    // The logo twice as wide: 20 × 10 sunk 3.
    must(ops.amend(rect.feature, { p1: [25, 15] }, meta(ops, "a wider logo")));
    close(volumeOf(ops, "Base"), 24000 - 600);
    const fresh = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry));
    expect(fresh.getState().steps.find((s) => s.stepId === r.feature)!.status).toBe("ok");
    close(volumeOf(fresh, "Base"), volumeOf(ops, "Base"));
  });

  // Value: protects=guide §10's amend rule for an emboss's one reference: its face amended to the bottom of the same body
  // raises the logo below it, and to the top of another body built before it (targets moved with it, an offset bringing
  // the logo over it) raises it there and gives the first body back as it was; a face of a body built after the emboss is
  // refused; a fresh replay of the log builds the same bodies in the same places; fails_when=the memo keeps the old face's
  // build, the slab is built on the wrong side of a downward face, the old target keeps the logo, or the log does not
  // replay; why_new=no test moved an emboss onto another face; seam=cadops amend's emboss branch (embossFace, the step
  // order check), replay emboss's memo key and embossOnFace; no_claim=curved faces (not ported).
  it("moves onto another face of its body and onto another body by amend, and replays", () => {
    const { ops, block, logo } = blockLogo([5, 5], [15, 15], false);
    const other = box(ops, { p0: [60, 0], p1: [80, 20], distance: 5, name: "Other" }).extrude;
    const r = must(emboss(ops, { sketch: logo.feature, depth: 2, face: { step: block.feature, role: "top" } }));
    landed(r);
    const bbox = (o: PilotCadOps, name: string) => o.getState().bodies.find((b) => b.name === name)!.measures.bbox;
    close(volumeOf(ops, "Block"), 12200);
    expect(bbox(ops, "Block").max[2]).toBeCloseTo(12, 9);
    // The block's own bottom: the logo, seen along the sketch's normal, is raised 2 below it.
    landed(must(ops.amend(r.feature, { face: { step: block.feature, role: "bottom" } }, meta(ops, "under the block"))));
    close(volumeOf(ops, "Block"), 12200);
    expect([bbox(ops, "Block").min[2], bbox(ops, "Block").max[2]]).toEqual([expect.closeTo(-2, 9), expect.closeTo(10, 9)]);
    // Block's centre of mass: 12000 at z 5 and 200 at z −1.
    close(centerOf(ops, "Block")[2], (12000 * 5 + 200 * -1) / 12200);
    // Other's top, moved 60 along x to lie over it: Other takes the logo and Block is a plain box again.
    landed(must(ops.amend(r.feature, { face: { step: other.feature, role: "top" }, targets: ["Other"], offset_x: 60 }, meta(ops, "onto Other"))));
    close(volumeOf(ops, "Block"), 12000);
    close(volumeOf(ops, "Other"), 2000 + 200);
    expect(bbox(ops, "Other").max[2]).toBeCloseTo(7, 9);
    // Other's centre of mass: 2000 at (70, 10, 2.5) and 200 at (70, 10, 6).
    const want = [70, 10, (2000 * 2.5 + 200 * 6) / 2200];
    centerOf(ops, "Other").forEach((v, i) => close(v, want[i]!));
    expect(ops.getState().steps.find((s) => s.stepId === r.feature)!.status).toBe("ok");
    expect(ops.entries().at(-1)!.entry).toMatchObject({ kind: "amend", stepId: r.feature, params: { face: { step: other.feature, role: "top" }, targets: ["Other"], offset_x: 60 } });
    // A body built after the emboss: its faces are not there yet where the emboss reads them.
    const later = box(ops, { p0: [0, 40], p1: [40, 70], distance: 5, name: "Later" }).extrude;
    const revision = ops.revision;
    expect(refused(ops.amend(r.feature, { face: { step: later.feature, role: "top" }, targets: null }, meta(ops, "a later face")), "BadParams").context["pointer"]).toBe("/face");
    // Named as the target with it, the later body is refused first: the emboss cannot reach it either.
    expect(refused(ops.amend(r.feature, { face: { step: later.feature, role: "top" }, targets: ["Later"] }, meta(ops, "a later body")), "BadParams").context["pointer"]).toBe("/targets/0");
    expect(ops.revision).toBe(revision);
    const fresh = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry));
    expect(fresh.getState().steps.find((s) => s.stepId === r.feature)!.status).toBe("ok");
    for (const name of ["Block", "Other", "Later"]) {
      close(volumeOf(fresh, name), volumeOf(ops, name));
      centerOf(fresh, name).forEach((v, i) => close(v, centerOf(ops, name)[i]!));
    }
  });

  // Value: protects=upstream T-4536 (crates/ui-egui/src/op_auto.rs join_ahead, OpCheck::joined_for) as NuoCAD has it:
  // the live preview of an emboss or a joining extrude already builds the boolean, and OK of the same call at the same
  // revision lands under the preview's step id, so the replay memo hands it that build and the kernel runs no boolean;
  // a call that changed since, or a design that moved, builds afresh under a new id, and a replay of the log is the
  // same; fails_when=OK runs the boolean again, an id is taken twice, or a stale preview's build lands for other inputs;
  // why_new=new port; seam=cadops mintStep and mutate (AHEAD_COMMANDS), replay buildBodies memo; no_claim=the dialog's
  // OK waiting for its preview (ui-emboss-ok.test.ts).
  it("lands under the build its preview made, without running the boolean again", () => {
    const { ops, logo } = blockLogo();
    const booleans = vi.spyOn(kernel, "boolean");
    try {
      const params = { sketch: logo.feature, depth: 2 };
      const seen = must(ops.preview((m) => ops.execute("solid.emboss", params, m))).result.feature;
      expect(booleans).toHaveBeenCalled();
      // The same preview again builds nothing either.
      booleans.mockClear();
      expect(must(ops.preview((m) => ops.execute("solid.emboss", params, m))).result.feature).toBe(seen);
      expect(booleans).not.toHaveBeenCalled();
      const r = must(emboss(ops, params));
      landed(r);
      expect(r.feature).toBe(seen);
      expect(booleans).not.toHaveBeenCalled();
      close(volumeOf(ops, "Block"), 12200);
      // Taken once: a preview of the same params on the design it changed is another step.
      must(ops.edit.undo(meta(ops, "undo")));
      const again = must(ops.preview((m) => ops.execute("solid.emboss", params, m))).result.feature;
      expect(again).not.toBe(seen);
      // Changed inputs since the preview: built afresh under a new id.
      booleans.mockClear();
      const deeper = must(emboss(ops, { ...params, depth: 3 }));
      expect(deeper.feature).not.toBe(again);
      expect(booleans).toHaveBeenCalled();
      close(volumeOf(ops, "Block"), 12300);
      // An extrude that joins the block: the same.
      const rim = label(ops, 10, [0, 0], [40, 30], "Rim").feature;
      const join = { sketch: rim, distance: 1, operation: "join" as const };
      const joined = must(ops.preview((m) => ops.solid.extrude(join, m))).result.feature;
      booleans.mockClear();
      const j = must(ops.solid.extrude(join, meta(ops, "a rim")));
      expect([j.feature, booleans.mock.calls.length]).toEqual([joined, 0]);
      // The rim's 1 mm over the whole top, less the logo's first mm it covers.
      close(volumeOf(ops, "Block"), 12300 + 1200 - 100);
    } finally {
      booleans.mockRestore();
    }
    const fresh = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry));
    close(volumeOf(fresh, "Block"), volumeOf(ops, "Block"));
  });

  // Value: protects=a face that stops resolving is a conflict answered by rebind (to another flat face, checked and tried)
  // or retract; fails_when=the emboss fails silently or a rebind to a missing face lands; why_new=new command;
  // seam=replay locateFace, cadops resolve's emboss branch; no_claim=candidates' order.
  it("turns a lost face into a conflict that a rebind or a retract answers", () => {
    const make = () => {
      const { ops, block, logo } = blockLogo([5, 5], [15, 15], false);
      // Other stands where Block stands: once Block is gone, its top is where the logo lies.
      const other = box(ops, { p1: [40, 30], distance: 10, name: "Other" }).extrude;
      const r = must(emboss(ops, { sketch: logo.feature, depth: 2, face: { step: block.feature, role: "top" } }));
      landed(r);
      close(volumeOf(ops, "Block"), 12200);
      close(volumeOf(ops, "Other"), 12000);
      must(ops.retract(block.feature, meta(ops, "no block")));
      const c = ops.getState().conflicts.find((x) => x.ownerStep === r.feature)!;
      expect(c).toBeDefined();
      return { ops, other, r, c };
    };
    const { ops, other, r, c } = make();
    refused(ops.resolve(c.conflictKey, { rebind: { step: other.feature, role: "nope" } }, meta(ops, "a missing face")), "UnresolvedReference");
    must(ops.resolve(c.conflictKey, { rebind: { step: other.feature, role: "top" } }, meta(ops, "Other's top")));
    expect(ops.getState().steps.find((s) => s.stepId === r.feature)!.status).toBe("ok");
    close(volumeOf(ops, "Other"), 12200);
    const fresh = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry));
    close(volumeOf(fresh, "Other"), 12200);
    const dropped = make();
    must(dropped.ops.resolve(dropped.c.conflictKey, { retract: true }, meta(dropped.ops, "drop the emboss")));
    expect(dropped.ops.getState().steps.find((s) => s.stepId === dropped.r.feature)!.status).toBe("retracted");
    close(volumeOf(dropped.ops, "Other"), 12000);
  });
});
