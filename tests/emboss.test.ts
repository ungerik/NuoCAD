// solid.emboss (upstream crates/engine/src/cmd/features_more.rs emboss, crates/doc/src/eval_more.rs Emboss and
// crates/feature-plastic/src/emboss.rs emboss_project_pieces at 0d753a903ace19a2d8c0ddee6f98d845df70b223), called through
// PilotCadOps as an agent calls it. The cases and their volumes are upstream's (crates/engine/src/cmd/features_more_tests.rs:
// emboss_and_deboss_on_a_face, emboss_on_a_face_refuses_a_profile_off_it_and_leaves_the_design,
// emboss_with_no_face_raises_a_profile_on_a_flat_top_with_rounded_edges, ..._on_a_pocket_floor_with_rounded_inside_corners,
// emboss_offsets_shift_the_profiles, emboss_angle_turns_the_profiles_about_their_middle,
// emboss_offsets_are_not_turned_with_the_profiles, an_emboss_that_changes_nothing_says_so,
// an_emboss_apart_from_its_body_says_it_left_two_pieces, and the cylinder ones each test names).

import { describe, expect, it, vi } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import type { OpResult } from "../src/ops/cadops.js";
import { box, kernel, meta, must, refused, solver } from "./support.js";
import { heights, type WallFace } from "../src/ops/emboss.js";

const REL = 1e-6;
const close = (got: number, want: number, rel = REL) => expect(Math.abs(got - want)).toBeLessThanOrEqual(rel * Math.max(1, Math.abs(want)));
const volumeOf = (ops: PilotCadOps, name: string) => ops.getState().bodies.find((b) => b.name === name)!.measures.volume_mm3!;
const centerOf = (ops: PilotCadOps, name: string) => ops.getState().bodies.find((b) => b.name === name)!.measures.center_of_mass!;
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
  // holds the profile; why_new=new command; seam=replay inferWrapTarget, flatFaceHolds; no_claim=the wrap itself.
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

  // Value: protects=upstream an_emboss_that_changes_nothing_says_so and #34369: a deboss that misses says it changed
  // nothing; an emboss apart from its target is refused, also when it bridges two targets with a piece beside them, when
  // made and when edited, while a design saved before the refusal keeps its two pieces and may still be edited;
  // fails_when=the warning is lost, an emboss apart lands, or a saved one is lost; why_new=new command;
  // seam=replay applyTool's emboss wording, embossApart, cadops trial; no_claim=sheet metal (upstream's fixture is a
  // flange, here a box).
  it("warns when it changes nothing, and refuses an emboss apart from its body", () => {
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
    const a = two.getState().steps.find((s) => s.bodyName === "A")!.stepId;
    const revision = two.revision;
    expect(refused(emboss(two, { sketch: logo, depth: 1, targets: ["A"] }), "BadParams").what).toContain("the raised profile doesn't touch `A` and would leave it in 2 separate pieces; draw the profile over the body, or pick a target `face` to raise it onto");
    expect(two.revision).toBe(revision);
    const marks = must(two.sketch.create({ plane: { origin: [0, 0, 20], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, name: "Bridge" } as never, meta(two, "a bar and a square"))).feature;
    must(two.sketch.rectangleTwoPoint({ p0: [10, 5], p1: [50, 15] }, meta(two, "over both")));
    must(two.sketch.rectangleTwoPoint({ p0: [70, 5], p1: [80, 15] }, meta(two, "beyond B")));
    must(two.sketch.finish({}, meta(two, "done")));
    expect(refused(emboss(two, { sketch: marks, profiles: "all", depth: 1, targets: ["A", "B"] }), "BadParams").what).toContain("would leave it in 2 separate pieces");
    // An edit that takes a good one off its body.
    const good = must(emboss(two, { sketch: logo, depth: 1, targets: ["B"] }));
    landed(good);
    expect(refused(two.amend(good.feature, { targets: ["A"] }, meta(two, "onto A")), "BadParams").what).toContain("doesn't touch `A`");
    // The same step as an older version logged it.
    const old = two.entries().map(({ entry: e }) => (e.kind === "op" && e.stepId === good.feature ? { ...e, params: { ...e.params, targets: ["A"] }, decided: { ...e.decided, targets: [a] } } : e));
    const saved = PilotCadOps.fromEntries(kernel, solver, old as never);
    const kept = saved.getState().steps.find((s) => s.stepId === good.feature)!;
    expect(kept.status).toBe("ok");
    expect(kept.warning).toContain("the joined piece doesn't touch `A`, so `A` is now in 2 separate pieces");
    expect(kept.warning).not.toContain("New Body");
    close(volumeOf(saved, "A"), 8100);
    close(volumeOf(saved, "B"), 8000);
    landed(must(saved.amend(good.feature, { depth: 2 }, meta(saved, "higher"))));
    // Refused again after its body was renamed, in the name it has now (renamedOutcome).
    const b = two.getState().steps.find((x) => x.bodyName === "B")!.stepId;
    const beside = label(two, 20, [70, 5], [80, 15], "Beside").feature;
    expect(refused(two.amend(good.feature, { sketch: beside }, meta(two, "beside B")), "BadParams").what).toContain("doesn't touch `B`");
    must(two.amend(b, { name: "Plate" }, meta(two, "rename B")));
    expect(refused(two.amend(good.feature, { sketch: beside }, meta(two, "beside it still")), "BadParams").what).toContain("doesn't touch `Plate`");
    close(volumeOf(saved, "A"), 8200);
    must(two.edit.undo(meta(two, "undo")));
    const sunk = must(emboss(two, { sketch: logo, depth: 1, mode: "deboss", targets: ["A"] }));
    expect(sunk.warnings.join("\n")).toContain("deboss changed nothing");
    expect(sunk.warnings.join("\n")).not.toContain("separate pieces");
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
    // An amend is tried first: moved onto Other's top, off the logo, it is refused with upstream's words.
    expect(refused(ops.amend(r.feature, { face: { step: other.feature, role: "top" }, targets: ["Other"] }, meta(ops, "onto Other")), "BadParams").what).toContain("profile 1 of 1 lies off it");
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

/** A solid cylinder round the z axis from z 0 up `h` (named `name`), or, with `cut`, cut from that body. */
function cylinder(ops: PilotCadOps, r: number, h: number, name: string, cut?: string): OpResult {
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "the cylinder's sketch")));
  must(ops.sketch.circleCenter({ center: [0, 0], radius: r }, meta(ops, "its circle")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  const made = must(ops.solid.extrude({ distance: h, ...(cut ? { operation: "cut", targets: [cut] } : { name }) } as never, meta(ops, "the cylinder")));
  landed(made);
  return made;
}

/** A sketch on the plane touching a wall round the z axis at y `y` (x along −X, y up the axis), with what `draw` adds. */
function onWallPlane(ops: PilotCadOps, y: number, name: string, draw: () => void): string {
  const s = must(ops.sketch.create({ plane: { origin: [0, y, 0], x_dir: [-1, 0, 0], y_dir: [0, 0, 1] }, name } as never, meta(ops, "a sketch touching the wall"))).feature;
  draw();
  must(ops.sketch.finish({}, meta(ops, "done")));
  return s;
}

/** Upstream cylinder_badge: the cylinder Sleeve, radius 10 and 20 high, and the sketch Badge on the plane touching its
 *  wall with the rectangle p0..p1 (by default −2..2 round the wall, 5..10 up). */
function cylinderBadge(p0: [number, number] = [-2, 5], p1: [number, number] = [2, 10]) {
  const ops = new PilotCadOps(kernel, solver);
  const sleeve = cylinder(ops, 10, 20, "Sleeve");
  const badge = onWallPlane(ops, 10, "Badge", () => must(ops.sketch.rectangleTwoPoint({ p0, p1 }, meta(ops, "the badge"))));
  return { ops, sleeve, badge, wall: { step: sleeve.feature, role: "side:c1" } };
}

/** A tube round the z axis, radii 20 and 16, 30 high; `half` keeps the half with y above 0 (upstream's half tube). */
function tube(half: boolean) {
  const ops = new PilotCadOps(kernel, solver);
  const made = cylinder(ops, 20, 30, "Tube");
  let last = cylinder(ops, 16, 30, "", "Tube");
  if (half) {
    must(ops.sketch.create({ plane: { origin: [0, 0, -5], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } } as never, meta(ops, "below the tube")));
    must(ops.sketch.rectangleTwoPoint({ p0: [-25, -25], p1: [25, 0] }, meta(ops, "the half to cut")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    last = must(ops.solid.extrude({ distance: 40, operation: "cut", targets: ["Tube"] } as never, meta(ops, "cut it in half")));
    landed(last);
  }
  return { ops, made, last };
}

/** A face of a step's result whose role ends with `tail` (a face a cut keeps is named by its first maker's step). */
const roleOf = (ops: PilotCadOps, step: string, tail: string) => ops.getState().steps.find((s) => s.stepId === step)!.topology!.faces.find((f) => f.role.endsWith(tail))!.role;

/** Upstream's "Emboss" text stands in here as a 20 × 6 bar with a hole of radius 2: its area. */
const BAR_AREA = 120 - 4 * Math.PI;
const bar = (ops: PilotCadOps) => () => {
  must(ops.sketch.rectangleTwoPoint({ p0: [-10, 10], p1: [10, 16] }, meta(ops, "the bar")));
  must(ops.sketch.circleCenter({ center: [0, 13], radius: 2 }, meta(ops, "its hole")));
};
/** The bar with its hole, picked as one profile. */
const BAR_PROFILE = [{ point: [-8, 13] }];

// The cylinder wrap: upstream emboss.rs emboss_cylinder_at and infer_cylinder_emboss, features_more.rs
// infer_emboss_selection. Its volumes are exact: a profile of area A wrapped from the wall's radius r to rr keeps its arc
// length, so it adds or takes A·|rr² − r²|/(2r).
describe("solid.emboss round a cylinder wall", () => {
  // Value: protects=upstream cylinder_emboss_persists_selection_and_replays_radial_depth and cylinder_deboss_is_connected_
  // a_circle_wraps_and_a_profile_past_the_wall_fails_atomically: on the picked wall a 4 × 5 badge adds 21 (depth 1) and 44
  // (depth 2), takes 19 debossed, a circle of radius 1 adds π·21/20, the step records the face by role, and the body
  // stays one piece; fails_when=the profile is projected flat, the wrap stretches arc length, or the face is recorded by
  // index; why_new=the wrap is ported; seam=replay embossOnWall, wrapOnWall, GeometryKernel.wrap; no_claim=parameters
  // as depth (not ported).
  it("wraps a badge and a circle round a picked wall (upstream cylinder_badge)", () => {
    for (const [depth, mode, want] of [[1, "emboss", 21], [2, "emboss", 44], [1, "deboss", -19]] as const) {
      const { ops, badge, wall } = cylinderBadge();
      const before = volumeOf(ops, "Sleeve");
      const r = must(emboss(ops, { sketch: badge, depth, mode, face: wall, targets: ["Sleeve"] }));
      landed(r);
      expect(r.warnings).toEqual([]);
      close(volumeOf(ops, "Sleeve") - before, want, 1e-5);
      expect(ops.getState().bodies.map((b) => b.name)).toEqual(["Sleeve"]);
      const op = ops.entries().map((e) => e.entry).find((e) => e.kind === "op" && e.stepId === r.feature);
      expect(op).toMatchObject({ params: { face: wall } });
    }
    const round = cylinderBadge();
    const circle = onWallPlane(round.ops, 10, "Circle Badge", () => must(round.ops.sketch.circleCenter({ center: [0, 7.5], radius: 1 }, meta(round.ops, "a circle"))));
    const before = volumeOf(round.ops, "Sleeve");
    landed(must(emboss(round.ops, { sketch: circle, depth: 1, face: round.wall })));
    close(volumeOf(round.ops, "Sleeve") - before, (Math.PI * 21) / 20, 1e-5);
  });

  // Value: protects=upstream's refusals on a whole cylinder: a profile past the top end ("endcap"), one longer than a
  // turn ("seam"), a deboss as deep as the radius ("reaches the axis"), each leaving the design as it was; and a 40 mm
  // band across the back of the wall wraps (+210, tangency-labs/solidcore#3409) wherever the kernel put its seam;
  // fails_when=a refusal lands a step, or the kernel's seam refuses a profile upstream wraps; why_new=the wrap is
  // ported; seam=emboss.ts planWrap; no_claim=the wording of a refusal past the start of its sentence.
  it("refuses a profile past an end or a turn, and wraps one across the back (upstream cylinder_auto_inference_refuses_...)", () => {
    for (const [p0, p1, face, depth, why] of [
      [[-2, 15], [2, 25], true, 1, "cylinder emboss: profile crosses a cylinder seam or endcap boundary"],
      [[-35, 5], [35, 10], false, 1, "cylinder emboss: profile wraps past a full turn across the cylinder seam"],
      [[-2, 5], [2, 10], true, 10, "cylinder emboss: depth reaches the axis"],
    ] as const) {
      const { ops, badge, wall } = cylinderBadge(p0 as [number, number], p1 as [number, number]);
      const revision = ops.revision;
      const e = refused(emboss(ops, { sketch: badge, depth, mode: "deboss", ...(face ? { face: wall } : {}) }), "BadParams");
      expect(e.what).toContain(why);
      expect(ops.revision).toBe(revision);
      expect(embossSteps(ops)).toEqual([]);
    }
    for (const face of [true, false]) {
      const { ops, badge, wall } = cylinderBadge([-20, 5], [20, 10]);
      const before = volumeOf(ops, "Sleeve");
      landed(must(emboss(ops, { sketch: badge, depth: 1, ...(face ? { face: wall } : {}) })));
      close(volumeOf(ops, "Sleeve") - before, 210, 1e-5);
    }
  });

  // Value: protects=upstream an_emboss_from_across_the_axis_never_stacks_profiles_at_one_height (#37373) and #34035: a sketch
  // square to the axis with profiles apart across the direction it loses is refused, offsets or not, while level ones, a
  // single one and an upright plane still wrap; a sketch beside the wall's ends is told which way to face;
  // fails_when=both land on one height, or a legal one is refused; why_new=built wrong before; seam=emboss.ts layOnWall;
  // no_claim=a sketch leaning towards the axis.
  it("refuses profiles that would all land at one height (upstream stacks_at_one_height)", () => {
    const post = (plane: Record<string, unknown>, rects: [number, number, number, number][], extra: Record<string, unknown> = {}) => {
      const ops = new PilotCadOps(kernel, solver);
      const made = cylinder(ops, 25, 60, "Post");
      const sketch = must(ops.sketch.create({ plane, name: "Marks" } as never, meta(ops, "marks"))).feature;
      for (const [x0, y0, x1, y1] of rects) must(ops.sketch.rectangleTwoPoint({ p0: [x0, y0], p1: [x1, y1] }, meta(ops, "a mark")));
      must(ops.sketch.finish({}, meta(ops, "done")));
      const before = volumeOf(ops, "Post");
      const r = emboss(ops, { sketch, profiles: "all", depth: 1, face: { step: made.feature, role: "side:c1" }, ...extra });
      return { ops, r, added: () => volumeOf(ops, "Post") - before };
    };
    const level = { origin: [0, 0, 30], x_dir: [1, 0, 0], y_dir: [0, 1, 0] };
    const words = "this sketch plane is square to the cylinder's axis, so the profiles would all land at one height; draw them on a plane along the axis";
    for (const rects of [[[-4, 5, 4, 11], [-4, -15, 4, -5]]] as [number, number, number, number][][]) {
      expect(refused(post(level, rects).r, "BadParams").what).toContain(words);
      expect(refused(post(level, rects, { offset_y: 9 }).r, "BadParams").what).toContain(words);
      const upright = post({ origin: [0, -25, 30], x_dir: [1, 0, 0], y_dir: [0, 0, 1] }, [[-4, 5, 4, 11], [-4, -15, 4, -5]]);
      landed(must(upright.r));
      expect(upright.added()).toBeCloseTo(130.56, 2);
    }
    for (const rects of [[[-9, 5, -1, 11], [1, 5, 9, 11]], [[-4, 5, 4, 11]]] as [number, number, number, number][][]) {
      const one = post(level, rects);
      const r = must(one.r);
      landed(r);
      expect(r.warnings.join()).not.toContain("one height");
      expect(one.added()).toBeGreaterThan(40 * rects.length);
    }
    const above = { ...level, origin: [0, 0, 90] };
    expect(refused(post(above, [[-4, 5, 4, 11]]).r, "BadParams").what).toContain("the sketch plane must face the selected wall: parallel to the axis and outside it");
    expect(refused(post(above, [[-90, 5, 90, 11]]).r, "BadParams").what).toContain("not fitting the selected target face");
  });

  // Value: protects=upstream cylinder_emboss_offsets_slide_the_wrap_round_and_along_the_wall and cylinder_auto_inference_
  // follows_the_offsets: offsets slide the wrap round the wall by arc length and along the axis, as drawing the badge
  // there does, and with no face the wall is found from where the offsets put the profiles; fails_when=offsets are read
  // as world axes, or the inference reads the profiles before the offsets; why_new=the wrap is ported;
  // seam=replay inferWrapTarget, placeProfiles; no_claim=none beyond protects.
  it("slides the wrap by the offsets, and infers the wall from where they put it", () => {
    const shifted = cylinderBadge();
    landed(must(emboss(shifted.ops, { sketch: shifted.badge, depth: 1, face: shifted.wall, offset_x: 3, offset_y: 5 })));
    const drawn = cylinderBadge([1, 10], [5, 15]);
    landed(must(emboss(drawn.ops, { sketch: drawn.badge, depth: 1, face: drawn.wall })));
    close(volumeOf(shifted.ops, "Sleeve"), volumeOf(drawn.ops, "Sleeve"));
    centerOf(shifted.ops, "Sleeve").forEach((c, i) => expect(c).toBeCloseTo(centerOf(drawn.ops, "Sleeve")[i]!, 6));
    // Drawn above the sleeve and brought down onto its wall: it wraps.
    const high = cylinderBadge([-2, 25], [2, 30]);
    const before = volumeOf(high.ops, "Sleeve");
    landed(must(emboss(high.ops, { sketch: high.badge, depth: 1, offset_y: -20 })));
    close(volumeOf(high.ops, "Sleeve") - before, 21, 1e-5);
    const low = cylinderBadge();
    landed(must(emboss(low.ops, { sketch: low.badge, depth: 1, face: low.wall })));
    centerOf(high.ops, "Sleeve").forEach((c, i) => expect(c).toBeCloseTo(centerOf(low.ops, "Sleeve")[i]!, 6));
  });

  // Value: protects=upstream cylinder_auto_inference_retains_selected_holes_and_nested_islands and its ambiguity refusal:
  // a frame with an island inside its hole wraps as 16·(d + d²/20) either way, and two bodies whose walls the sketch
  // touches are refused until targets names one; fails_when=a hole is filled, an island dropped, or the first body is
  // taken silently; why_new=the wrap is ported; seam=replay inferWrapTarget; no_claim=none beyond protects.
  it("keeps holes and islands, and refuses two tangent cylinders (upstream cylinder_auto_inference_...)", () => {
    for (const mode of ["emboss", "deboss"] as const) {
      const { ops, badge } = cylinderBadge();
      must(ops.sketch.edit({ sketch: badge }, meta(ops, "add a hole and an island")));
      must(ops.sketch.rectangleTwoPoint({ p0: [-1, 6], p1: [1, 9] }, meta(ops, "the hole")));
      must(ops.sketch.rectangleTwoPoint({ p0: [-0.5, 6.5], p1: [0.5, 8.5] }, meta(ops, "the island")));
      must(ops.sketch.finish({}, meta(ops, "done")));
      const before = volumeOf(ops, "Sleeve");
      landed(must(emboss(ops, { sketch: badge, depth: 1, mode, profiles: [{ point: [1.5, 7.5] }, { point: [0, 7.5] }] })));
      const d = mode === "emboss" ? 1 : -1;
      close(volumeOf(ops, "Sleeve") - before, 16 * (d + (d * d) / 20), 1e-5);
    }
    const ops = new PilotCadOps(kernel, solver);
    cylinder(ops, 10, 20, "Sleeve");
    cylinder(ops, 10, 20, "Coincident");
    const badge = onWallPlane(ops, 10, "Badge", () => must(ops.sketch.rectangleTwoPoint({ p0: [-2, 5], p1: [2, 10] }, meta(ops, "the badge"))));
    expect(refused(emboss(ops, { sketch: badge, depth: 1 }), "BadParams").what).toContain("multiple tangent cylinders match the selected profiles; select a target face or body");
    expect(embossSteps(ops)).toEqual([]);
    const before = volumeOf(ops, "Coincident");
    landed(must(emboss(ops, { sketch: badge, depth: 1, targets: ["Sleeve"] })));
    close(volumeOf(ops, "Sleeve"), 2000 * Math.PI + 21, 1e-6);
    close(volumeOf(ops, "Coincident"), before);
  });

  // Value: protects=upstream emboss_text_wraps_round_a_whole_tube_outside_and_in_its_bore and emboss_text_wraps_onto_a_
  // half_tube: on a tube's outside (r 20) and in its bore (r 16), whole and halved, an emboss and a deboss change the
  // volume by A·|rr² − r²|/(2r) within upstream's 1e-4; in the bore raised is towards the axis; fails_when=the bore's
  // side is read backwards, or a partial wall is refused; why_new=the wrap is ported; seam=emboss.ts wallFrame,
  // completeWall, replay wrapOnWall; no_claim=sketch text (not ported: a bar with a hole stands in).
  it("wraps round a tube outside and in its bore, whole and halved (upstream emboss_text_wraps_...)", () => {
    for (const [r, mode, rr] of [[20, "emboss", 21], [20, "deboss", 19], [16, "emboss", 15], [16, "deboss", 17]] as const) {
      const { ops, made } = tube(false);
      const text = onWallPlane(ops, r, "Text", bar(ops));
      const before = volumeOf(ops, "Tube");
      const face = r === 20 ? { step: made.feature, role: "side:c1" } : undefined;
      landed(must(emboss(ops, { sketch: text, depth: 1, mode, profiles: BAR_PROFILE, ...(face ? { face } : {}) })));
      const want = (BAR_AREA * Math.abs(rr * rr - r * r)) / (2 * r);
      close(volumeOf(ops, "Tube") - before, mode === "emboss" ? want : -want, 1e-4);
    }
    for (const [mode, rr] of [["emboss", 21], ["deboss", 19]] as const) {
      const { ops, last } = tube(true);
      const text = onWallPlane(ops, 20, "Text", bar(ops));
      const before = volumeOf(ops, "Tube");
      landed(must(emboss(ops, { sketch: text, depth: 1, mode, profiles: BAR_PROFILE, face: { step: last.feature, role: roleOf(ops, last.feature, ":side:c1") } })));
      close(volumeOf(ops, "Tube") - before, (BAR_AREA * (rr * rr - 400)) / 40, 1e-4);
    }
  });

  // Value: protects=upstream's refusals on a tube and a half tube: a deboss through the tube's wall ("reaches the axis or
  // inner wall"), a profile past the half tube's edge, and a deboss on the half tube that breaks into its bore (upstream
  // meets: "the sunk profile breaks through another face of the body"); fails_when=a deboss leaves a hole in the wall or
  // a profile hangs off the half; why_new=the wrap is ported; seam=emboss.ts planWrap, replay wrapOnWall's sector check;
  // no_claim=a raised profile into another part (same check, other side).
  it("refuses a deboss through the wall and a profile off a half tube", () => {
    const whole = tube(false);
    const text = onWallPlane(whole.ops, 20, "Text", bar(whole.ops));
    expect(refused(emboss(whole.ops, { sketch: text, depth: 5, mode: "deboss", profiles: BAR_PROFILE }), "BadParams").what).toContain("cylinder emboss: depth reaches the axis or inner wall");
    const half = tube(true);
    const wide = onWallPlane(half.ops, 20, "Wide", () => must(half.ops.sketch.rectangleTwoPoint({ p0: [-40, 10], p1: [40, 16] }, meta(half.ops, "past the edge"))));
    expect(refused(emboss(half.ops, { sketch: wide, depth: 1 }), "BadParams").what).toContain("cylinder emboss: profile crosses a cylinder seam or endcap boundary");
    const deep = onWallPlane(half.ops, 20, "Deep", bar(half.ops));
    expect(refused(emboss(half.ops, { sketch: deep, depth: 5, mode: "deboss", profiles: BAR_PROFILE }), "BadParams").what).toContain("cylinder emboss: the sunk profile breaks through another face of the body");
    expect(embossSteps(half.ops)).toEqual([]);
  });

  // Value: protects=upstream emboss_placement_on_a_partial_cylinder_wall: a sketch 10 clear of a half round's wall, its
  // wall picked, lays the 6 × 5 mark on the wall at its centroid (a little over 30 added), moved round and along it by the
  // offsets as drawing it there does, standing up when turned 90°; a depth not below the radius is refused;
  // fails_when=the mark is projected along the sketch's normal, or the offsets move it in world axes; why_new=the
  // projection onto a wall is ported; seam=emboss.ts layOnWall, replay embossOnWall; no_claim=other curved faces.
  it("lays a sketch off the wall onto a picked half round (upstream half_round_mark)", () => {
    const halfRoundMark = (p0: [number, number] = [-3, 5], p1: [number, number] = [3, 10]) => {
      const ops = new PilotCadOps(kernel, solver);
      cylinder(ops, 20, 30, "Half");
      must(ops.sketch.create({ plane: { origin: [0, 0, -5], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } } as never, meta(ops, "below")));
      must(ops.sketch.rectangleTwoPoint({ p0: [-25, -50], p1: [25, 0] }, meta(ops, "the half to cut")));
      must(ops.sketch.finish({}, meta(ops, "done")));
      const cut = must(ops.solid.extrude({ distance: 40, operation: "cut", targets: ["Half"] } as never, meta(ops, "cut it")));
      const mark = onWallPlane(ops, 30, "Mark", () => must(ops.sketch.rectangleTwoPoint({ p0, p1 }, meta(ops, "the mark"))));
      return { ops, mark, face: { step: cut.feature, role: roleOf(ops, cut.feature, ":side:c1") } };
    };
    const before = 200 * Math.PI * 30;
    const moved = halfRoundMark();
    landed(must(emboss(moved.ops, { sketch: moved.mark, depth: 1, face: moved.face, offset_x: 4, offset_y: 10 })));
    const added = volumeOf(moved.ops, "Half") - before;
    expect(added).toBeGreaterThan(29);
    expect(added).toBeLessThan(31.5);
    const there = halfRoundMark([1, 15], [7, 20]);
    landed(must(emboss(there.ops, { sketch: there.mark, depth: 1, face: there.face })));
    centerOf(moved.ops, "Half").forEach((c, i) => expect(c).toBeCloseTo(centerOf(there.ops, "Half")[i]!, 6));
    const turned = halfRoundMark();
    landed(must(emboss(turned.ops, { sketch: turned.mark, depth: 1, face: turned.face, angle: 90 })));
    const standing = volumeOf(turned.ops, "Half") - before;
    expect(standing).toBeGreaterThan(29);
    expect(standing).toBeLessThan(31.5);
    const deep = halfRoundMark();
    expect(refused(emboss(deep.ops, { sketch: deep.mark, depth: 19, face: deep.face }), "BadParams").what).toContain("emboss: the depth must stay below the cylinder's radius");
  });

  // Value: protects=guide §10 and the owner's rename rule on a wrap: an amend of the depth rebuilds (+44), an amend of the
  // badge moves it, a rename of the body keeps the step, a second wrap over the first's face point finds the wall
  // again, and a fresh replay of the log gives the same volume; fails_when=the memo keeps the old wrap, the covered face
  // point conflicts, or the log does not replay; why_new=the wrap is ported; seam=replay locateFace's cylinder fallback,
  // PilotCadOps.fromEntries; no_claim=none beyond protects.
  it("follows amends and renames, wraps twice on one wall, and replays from the log", () => {
    const { ops, sleeve, badge, wall } = cylinderBadge([-2, 2], [2, 7]);
    const base = 2000 * Math.PI;
    const r = must(emboss(ops, { sketch: badge, depth: 1, face: wall }));
    landed(r);
    must(ops.amend(r.feature, { depth: 2 }, meta(ops, "deeper")));
    close(volumeOf(ops, "Sleeve"), base + 44, 1e-6);
    must(ops.amend(sleeve.feature, { name: "Can" }, meta(ops, "rename")));
    expect(ops.getState().steps.find((s) => s.stepId === r.feature)!.status).toBe("ok");
    // The badge's middle covers the point the wall's role was read at: the second wrap finds the wall again.
    const second = onWallPlane(ops, 10, "Second", () => must(ops.sketch.rectangleTwoPoint({ p0: [-2, 12], p1: [2, 17] }, meta(ops, "a second badge"))));
    landed(must(emboss(ops, { sketch: second, depth: 1, face: wall })));
    close(volumeOf(ops, "Can"), base + 44 + 21, 1e-6);
    // A third over the second's footprint crosses the edge of the hole it left in the wall.
    const over = onWallPlane(ops, 10, "Over", () => must(ops.sketch.rectangleTwoPoint({ p0: [-1, 15], p1: [1, 19] }, meta(ops, "over the second"))));
    expect(refused(emboss(ops, { sketch: over, depth: 1, face: wall }), "BadParams").what).toContain("cylinder emboss: profile crosses an edge of the cylindrical face (a cut's, a seam's or an endcap's)");
    const again = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry));
    close(volumeOf(again, "Can"), base + 44 + 21, 1e-6);
  });

  // Value: protects=the not-ported line: a curved face that is not a cylinder wall (an ellipse's side) and a wall that is
  // not a rectangle in angle and height (a half tube with a notch cut into its edge) are refused as not ported, and
  // nothing lands; fails_when=such a face is wrapped or projected wrongly; why_new=the wrap is ported, these are not;
  // seam=replay embossOnFace, emboss.ts WallNotPorted; no_claim=upstream's exact read of such walls (wall_outline).
  it("refuses other curved faces and notched walls as not ported", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "the oval's sketch")));
    must(ops.sketch.ellipse({ center: [0, 0], major: [20, 0], minor_radius: 10, axes: false }, meta(ops, "an oval")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const oval = must(ops.solid.extrude({ distance: 20, name: "Oval" }, meta(ops, "the oval")));
    const side = ops.getState().steps.find((s) => s.stepId === oval.feature)!.topology!.faces.find((f) => f.role.startsWith("side:"))!.role;
    const sketch = onWallPlane(ops, 10, "Label", () => must(ops.sketch.rectangleTwoPoint({ p0: [-2, 5], p1: [2, 10] }, meta(ops, "a label"))));
    const e = refused(emboss(ops, { sketch, depth: 1, face: { step: oval.feature, role: side } }), "BadParams");
    expect(e.what).toContain("is curved but not a cylinder wall");
    expect(e.context["cause"]).toBe("not_ported");

    const { ops: notched, last } = tube(true);
    must(notched.sketch.create({ plane: { origin: [0, 0, 30], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } } as never, meta(notched, "on the top")));
    must(notched.sketch.rectangleTwoPoint({ p0: [-25, 15], p1: [-12, 25] }, meta(notched, "a notch")));
    must(notched.sketch.finish({}, meta(notched, "done")));
    landed(must(notched.solid.extrude({ distance: 10, direction: "negative", operation: "cut", targets: ["Tube"] } as never, meta(notched, "cut the notch"))));
    const text = onWallPlane(notched, 20, "Text", bar(notched));
    const w = refused(emboss(notched, { sketch: text, depth: 1, profiles: BAR_PROFILE, face: { step: last.feature, role: roleOf(notched, last.feature, ":side:c1") } }), "BadParams");
    expect(w.what).toContain("not bounded by two arcs round its axis and two lines along it");
    expect(w.context["cause"]).toBe("not_ported");
    expect(embossSteps(notched)).toEqual([]);
  });
});

describe("a wall's heights", () => {
  // Value: protects=the reach along the wall's axis of a face of the wall whose own axis points the other way (OCCT
  // may store faces of one cylinder either way round): layOnWall's ring spans the wall's real heights; fails_when=the
  // origin's shift is turned over with the face's axis, so the ring is cut at the wrong heights; why_new=code review
  // 2026-12-14; seam=heights.
  it("turns a face's own reach over, never the shift to its origin", () => {
    const face = (origin: [number, number, number], axis: [number, number, number], along: [number, number]) =>
      ({ kind: "cylinder", origin, axis, radius: 10, convex: true, along, xDir: [1, 0, 0], angles: [0, Math.PI], fullTurn: false, rectangular: true, holes: [], index: 0 }) as WallFace;
    // Axis +z from 10 mm up, reaching 0..5 along it: 10..15 from the origin.
    expect(heights(face([0, 0, 10], [0, 0, 1], [0, 5]), [0, 0, 0], [0, 0, 1])).toEqual([10, 15]);
    // Axis −z from 10 mm up, reaching 0..5 along it (downwards): 5..10 from the origin.
    expect(heights(face([0, 0, 10], [0, 0, -1], [0, 5]), [0, 0, 0], [0, 0, 1])).toEqual([5, 10]);
  });
});
