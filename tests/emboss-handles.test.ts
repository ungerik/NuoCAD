// The Emboss dialog's handles (src/ui/dialogs/embossHandles.ts): upstream's move marker and turn ring, ported from
// ui-egui place_gizmo/emboss.rs at solidcraft 0d753a90 with the planar cases of its emboss_tests.rs, and NuoCAD's own
// depth arrow, the Extrude arrow at a tenth of its rate. Pure maths on a stand-in sketch and face at the live camera; the
// handles driven in the app are in tests/ui-emboss.test.ts and tests/emboss-handles-overlay.test.ts.

import { beforeEach, describe, expect, it } from "vitest";
import type { DisplayTessellation } from "../src/kernel/types.js";
import type { SketchView } from "../src/ops/cadops.js";
import type { BodyView } from "../src/runtime/protocol.js";
import { arrowOnScreen, arrowStep, dragTo, pressGap, snapStep } from "../src/ui/dialogs/extrudeArrow.js";
import { angleOf, boxCorners, depthDragTo, dirAt, EMBOSS_ARROW_SCALE, embossArrow, embossOnto, embossPicked, facePlane, footprint, gripAngle, markerPlace, moveTo, nearer, readout, turnTo, writeLength, type EmbossDialog, type EmbossPicked, type Onto } from "../src/ui/dialogs/embossHandles.js";
import { parseLength } from "../src/ui/sketch/snap.js";
import { add, camera, DEFAULT_CAMERA, halfHeight, type V3 } from "../src/ui/viewport/camera.js";
import { project, syncCamera, view } from "../src/ui/viewport/view.js";

/** emboss_tests.rs badge: a 20 × 8 rectangle from (10, 10) to (30, 18) on a plane `height` above the origin along the
 *  world's X and Y; its middle is at (20, 14). */
function badge(height: number): SketchView {
  const outer: [number, number][] = [[10, 10], [30, 10], [30, 18], [10, 18]];
  return { stepId: "badge", frame: { origin: [0, 0, height], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] }, profiles: [{ outer, holes: [], curves: ["a", "b", "c", "d"], pick: { curves: ["a", "b", "c", "d"] }, material: true, area: 160 }] } as unknown as SketchView;
}

/** emboss_tests.rs plate: the top of an 80 × 50 × 10 plate, face 4 of Plate. */
const TOP: Onto = { kind: "flat", body: "Plate", face: 4, point: [0, 0, 10], normal: [0, 0, 1] };
const ON_TOP = (x: number, y: number) => ({ body: "Plate", index: 4, point: [x, y, 10] as V3 });

function dialog(fields: Partial<EmbossDialog> = {}): EmbossDialog {
  return { kind: "emboss", sketch: "badge", profiles: [{ curves: ["a", "b", "c", "d"] }], face: null, depth: "1 mm", mode: "emboss", offsetX: "", offsetY: "", angle: "", ...fields };
}

/** emboss_tests.rs plate_emboss: the badge `height` above the origin, Emboss open on it with the plate's top as its
 *  Target Face, its fields as given. */
function plateEmboss(height: number, fields: Partial<EmbossDialog> = {}): { d: EmbossDialog; p: EmbossPicked } {
  const d = dialog(fields);
  return { d, p: embossPicked(d, badge(height), TOP)! };
}

const close = (a: readonly number[], b: readonly number[], tol = 1e-6) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]!) < tol);
const mm = (text: string) => parseLength(text)!;

beforeEach(() => {
  view.width = 800;
  view.height = 600;
  camera.set({ ...DEFAULT_CAMERA, distance: 60 });
  syncCamera(camera.get());
});

describe("emboss handles: the move marker (emboss.rs places, move_to, write_length)", () => {
  // Value: protects=the marker standing where the build puts the profiles' middle on a flat Target Face (along the
  // sketch's normal, the body between them or not) and facing the way the face does, so the ring lies on it; fails_when
  // =the marker stays up in the sketch or takes the sketch's normal for the face's; seam=none; no_claim=a tilted face
  // (covered by the landing's plane maths only).
  it("stands where the profiles land on the Target Face (the_marker_stands_where_the_profiles_land_on_the_target_face)", () => {
    for (const height of [30, 0]) {
      const at = markerPlace(plateEmboss(height).p)!;
      expect(close(at.at, [20, 14, 10]), `sketch at ${height}: ${at.at}`).toBe(true);
      expect(at.n).toEqual([0, 0, 1]);
    }
  });

  // Value: protects=upstream's drag of the marker: the offsets that land the middle under the pointer, on the round step
  // of the view or free with Alt/Ctrl, the angle left alone; fails_when=the offsets count from the shifted middle, the
  // step is skipped, or the free drag snaps; seam=snapStep; no_claim=the pick under the pointer (ui-emboss.test.ts).
  it("drags the profiles across the face to the view's round step, and free with Ctrl (a_drag_takes_the_offsets_to_a_round_step_of_the_view)", () => {
    const { d, p } = plateEmboss(30);
    const step = snapStep(halfHeight(camera.get()));
    expect(moveTo(p, d, ON_TOP(50, 34), step, false)).toEqual({ offsetX: "30.00 mm", offsetY: "20.00 mm" });
    // Off the steps both ways (0.37 and 0.21 of a step): snapped to the nearest, or kept with Ctrl held.
    const off = ON_TOP(50 + 0.37 * step, 34 + 0.21 * step);
    expect(moveTo(p, d, off, step, false)).toEqual({ offsetX: "30.00 mm", offsetY: "20.00 mm" });
    const free = moveTo(p, d, off, step, true)!;
    expect(Math.abs(mm(free.offsetX) - 30 - 0.37 * step)).toBeLessThan(1e-3);
    expect(Math.abs(mm(free.offsetY) - 20 - 0.21 * step)).toBeLessThan(1e-3);
    // The marker goes with the profiles.
    const moved = plateEmboss(30, { offsetX: "30.00 mm", offsetY: "20.00 mm" }).p;
    expect(close(markerPlace(moved)!.at, [50, 34, 10])).toBe(true);
  });

  // Value: protects=a field the drag did not move by half a step keeping its text (an expression or a typed precision),
  // and a press without a move changing nothing; fails_when=every drag rewrites both offsets, or a press rewrites "3.30
  // mm" as "3.50 mm"; seam=none; no_claim=none beyond protects.
  it("leaves what is typed in a field the drag did not move (a_drag_along_one_offset_leaves_what_is_typed_in_the_other, a_press_on_a_handle_changes_nothing)", () => {
    const step = 0.5;
    const one = plateEmboss(30, { offsetY: "2.50 mm", angle: "15.0 deg" });
    expect(moveTo(one.p, one.d, ON_TOP(50, 16.5), step, false)).toEqual({ offsetX: "30.00 mm", offsetY: "2.50 mm" });
    const still = plateEmboss(30, { offsetX: "3.30 mm", offsetY: "2.50 mm", angle: "12.0 deg" });
    const at = markerPlace(still.p)!.at;
    expect(moveTo(still.p, still.d, { body: "Plate", index: 4, point: at }, step, false)).toEqual({ offsetX: "3.30 mm", offsetY: "2.50 mm" });
    expect(turnTo(still.p, still.d.angle, [0, 0, 1], gripAngle(still.p, [0, 0, 1]), false)).toBe("12.0 deg");
    // A value brought to zero empties its field, which leaves it out of the command.
    expect(writeLength("3 mm", 0.1, 0.5, false)).toBe("");
    expect(writeLength("3 mm", 3.2, 0.5, true)).toBe("3.2 mm");
  });

  // Value: protects=the marker taking only the Target Face under the pointer, and any face with no Target Face (the
  // sketch then moves in itself); fails_when=a drag over another face or over nothing moves the profiles off the face;
  // seam=none; no_claim=none beyond protects.
  it("takes the Target Face only, and with none moves the profiles in the sketch (without_a_target_face_the_marker_stands_in_the_sketch_and_moves_the_profiles_in_it)", () => {
    const { d, p } = plateEmboss(30);
    expect(moveTo(p, d, { body: "Plate", index: 2, point: [50, 34, 10] }, 0.5, false)).toBeNull();
    expect(moveTo(p, d, null, 0.5, false)).toBeNull();
    const plain = embossPicked(d, badge(10), { kind: "sketch" })!;
    const at = markerPlace(plain)!;
    expect(close(at.at, [20, 14, 10]) && close(at.n, [0, 0, 1])).toBe(true);
    expect(moveTo(plain, d, { body: "Other", index: 7, point: [50, 34, 10] }, 0.5, false)).toEqual({ offsetX: "30.00 mm", offsetY: "20.00 mm" });
  });

  // Value: protects=the outline while a handle drags being the box round the profiles turned and moved as the build
  // places them, level with the face even past its edge, with the marker kept to drag them back by; fails_when=the box
  // turns about another point, or the marker goes with a middle off the face; seam=ops/emboss.ts placeProfiles' rule.
  it("outlines the box round the profiles where it is built (the_footprint_is_the_box_round_the_profiles_where_it_is_built)", () => {
    const at = (ps: V3[], want: [number, number][]) => ps.length === 4 && ps.every((q, i) => close(q, [...want[i]!, 10]));
    expect(at(footprint(plateEmboss(30).p), [[10, 10], [30, 10], [30, 18], [10, 18]])).toBe(true);
    expect(at(footprint(plateEmboss(30, { offsetX: "30 mm", offsetY: "20 mm", angle: "90 deg" }).p), [[54, 24], [54, 44], [46, 44], [46, 24]])).toBe(true);
    // profiles_moved_off_the_face_keep_their_handles_level_with_it
    expect(at(footprint(plateEmboss(30, { offsetX: "55 mm" }).p), [[65, 10], [85, 10], [85, 18], [65, 18]])).toBe(true);
    expect(close(markerPlace(plateEmboss(30, { offsetY: "-20 mm" }).p)!.at, [20, -6, 10])).toBe(true);
    expect(boxCorners([0, 0], [2, 2], [0, 0], 0)).toEqual([[0, 0], [2, 0], [2, 2], [0, 2]]);
  });
});

describe("emboss handles: the turn ring (emboss.rs angle, set, readout)", () => {
  const Z: V3 = [0, 0, 1];
  /** The ring angle about Z of the world direction `deg` degrees round from X. */
  const toward = (deg: number) => angleOf([Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180), 0], Z);

  // Value: protects=upstream's turn: the grip read back in the sketch as Angle, the nearer way round, in 5° steps
  // (half a step away from zero), counter-clockwise seen from above positive, whole turns dropped and zero emptying the
  // field; fails_when=the step, the sign or the wrap goes; seam=none; no_claim=the screen ring (ui-emboss.test.ts).
  it("turns the profiles as the Angle in 5° steps (the_grip_turns_the_profiles_as_the_angle_in_five_degree_steps)", () => {
    const { p } = plateEmboss(30);
    expect(gripAngle(p, Z)).toBeCloseTo(toward(0), 9);
    expect(turnTo(p, "", Z, toward(90), false)).toBe("90 deg");
    const turned = plateEmboss(30, { angle: "90 deg" }).p;
    expect(gripAngle(turned, Z)).toBeCloseTo(toward(90), 9);
    expect(close(markerPlace(turned)!.at, [20, 14, 10])).toBe(true); // the profiles turn about the marker
    expect(turnTo(turned, "90 deg", Z, toward(127), false)).toBe("125 deg"); // 127° is taken to the nearest 5°
    expect(turnTo(turned, "90 deg", Z, toward(127.3), true)).toBe("127.3 deg");
    expect(turnTo(turned, "90 deg", Z, toward(91), false)).toBe("90 deg"); // not half a step: as typed
    // Past a half turn: on from 200° by 30° the field holds 230°; a whole turn back to none empties it.
    expect(turnTo(plateEmboss(30, { angle: "200 deg" }).p, "200 deg", Z, toward(230), false)).toBe("230 deg");
    expect(turnTo(plateEmboss(30, { angle: "355 deg" }).p, "355 deg", Z, toward(1), false)).toBe("");
    expect(readout("230 deg")).toBe(230);
    expect(readout("")).toBe(0);
    expect(nearer(1.5 * Math.PI)).toBeCloseTo(-0.5 * Math.PI, 12);
    expect(angleOf(dirAt(Z, 1.2), Z)).toBeCloseTo(1.2, 12);
  });
});

describe("emboss handles: the Target Face from the mesh", () => {
  /** Two triangles of one face; with `bent`, the second faces another way, as a curved face's do. */
  function mesh(bent: boolean): DisplayTessellation {
    const n2 = bent ? [0, 1, 0] : [0, 0, 1];
    return {
      purpose: "display",
      positions: new Float32Array([0, 0, 10, 1, 0, 10, 0, 1, 10, 1, 1, 10]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, ...n2]),
      indices: new Uint32Array([0, 1, 2, 1, 3, 2]),
      faces: [{ start: 0, count: 6, center: [0.5, 0.5, 10] }],
      lines: new Float32Array(),
      edges: [],
    } as unknown as DisplayTessellation;
  }

  // Value: protects=the handles finding a flat Target Face's plane and outward normal from its drawn mesh, and showing
  // none for a curved one (NuoCAD's emboss refuses curved faces) or a face no body has; fails_when=a curved face gets
  // handles that place nothing the build makes; seam=runtime/protocol BodyView face refs; no_claim=the kernel's own
  // flatness test.
  it("takes a flat face's plane and refuses a curved one", () => {
    expect(facePlane(mesh(false), 0)).toEqual({ point: [0, 0, 10], normal: [0, 0, 1] });
    expect(facePlane(mesh(true), 0)).toBeNull();
    const body = (bent: boolean): BodyView => ({ name: "Plate", step: "s1", maker: "s1", meshId: bent ? "m2" : "m1", faces: [{ ref: { step: "s1", role: "top" }, label: "top" }], edges: [] });
    const meshes = new Map([["m1", mesh(false)], ["m2", mesh(true)]]);
    const face = { ref: { step: "s1", role: "top" }, label: "top" };
    expect(embossOnto({ face }, [body(false)], meshes)).toEqual({ kind: "flat", body: "Plate", face: 0, point: [0, 0, 10], normal: [0, 0, 1] });
    expect(embossOnto({ face }, [body(true)], meshes)).toBeNull();
    expect(embossOnto({ face: { ...face, ref: { step: "s1", role: "side" } } }, [body(false)], meshes)).toBeNull();
    expect(embossOnto({ face: null }, [], meshes)).toEqual({ kind: "sketch" });
  });
});

describe("emboss handles: the depth arrow (NuoCAD's own)", () => {
  /** The screen point `along` mm along the arrow from its base. */
  const onArrow = (g: NonNullable<ReturnType<typeof embossArrow>>, along: number) => project(add(g.base, g.n, along));

  // Value: protects=the arrow standing on the marker's place, along the face's outward normal for Emboss and into the
  // body for Deboss, on the sketch plane along its normal with no face, drawn 10× the depth; fails_when=the arrow stands
  // up in the sketch over a face, points out for a deboss, or is drawn 1:1; seam=extrudeArrow.ts arrowOnScreen.
  it("stands on the face or the sketch plane, out for Emboss and in for Deboss, 10× the depth", () => {
    const { d, p } = plateEmboss(30);
    const g = embossArrow(p, d)!;
    expect(close(g.base, [20, 14, 10])).toBe(true);
    expect(g.n).toEqual([0, 0, 1]);
    expect([g.length, g.scale]).toEqual([1, EMBOSS_ARROW_SCALE]);
    expect(embossArrow(p, { ...d, mode: "deboss" })!.n).toEqual([-0, -0, -1]);
    const plain = embossPicked(d, badge(30), { kind: "sketch" })!;
    expect(close(embossArrow(plain, d)!.base, [20, 14, 30])).toBe(true);
    // Drawn 10 mm long for 1 mm, and 40 px at least for a short depth (foreshortened in this view, as extrude's).
    const { bs, ts } = arrowOnScreen(embossArrow(p, { ...d, depth: "3 mm" })!);
    const tip = onArrow(g, 30);
    expect(Math.hypot(ts!.x - tip.x, ts!.y - tip.y)).toBeLessThan(1e-6);
    const short = arrowOnScreen(embossArrow(p, { ...d, depth: "0.1 mm" })!);
    expect(Math.hypot(short.ts!.x - short.bs.x, short.ts!.y - short.bs.y)).toBeGreaterThan(30);
    expect(bs).toEqual(project(g.base));
  });

  // Value: protects=the owner's request: the depth moves at a tenth of the extrude arrow's rate and snaps to a tenth of
  // its step at the same zoom, free with Alt/Ctrl, the tip staying under the pointer; fails_when=the depth moves 1:1,
  // snaps to snapStep itself, or a stem press jumps the value; seam=extrudeArrow.ts dragTo, pressGap, arrowStep.
  it("drags the depth at a tenth of the extrude rate on a 10× finer step", () => {
    const { d, p } = plateEmboss(30);
    const g = embossArrow(p, d)!;
    const step = snapStep(halfHeight(camera.get()));
    expect(step).toBe(0.5);
    expect(arrowStep(g)).toBeCloseTo(step / 10, 12);
    const drag = (from: number, to: number, free = false) => depthDragTo({ geom: g, mode: "emboss" }, pressGap(g, onArrow(g, from)), onArrow(g, to), free);
    // The pointer moved 10 mm along the arrow (what changes an extrude by 10 mm) changes the depth by 1 mm.
    expect(drag(10, 20)).toEqual({ depth: "2.00 mm", mode: "emboss" });
    // 13.3 mm along is a depth of 1.33, snapped to the 0.05 mm step; the extrude arrow would have written 13.50 mm.
    expect(drag(10, 13.3)).toEqual({ depth: "1.35 mm", mode: "emboss" });
    expect(dragTo({ ...g, scale: 1 }, 0, onArrow(g, 13.3), false)).toBe("13.50 mm");
    expect(mm(drag(10, 13.33, true)!.depth)).toBeCloseTo(1.333, 6);
    // Pressed on the stem 4 mm along and moved 5 mm: the depth grows by half a millimetre, no jump at the press.
    expect(drag(4, 9)).toEqual({ depth: "1.50 mm", mode: "emboss" });
  });

  // Value: protects=a drag back past the face flipping Emboss to Deboss (and back), as Extrude's distance goes negative
  // past its plane, the depth staying positive; fails_when=the depth goes negative (a dialog error) or sticks at the
  // face; seam=none; no_claim=a depth of exactly 0 on the way through (refused by embossCall as extrude's 0 is).
  it("flips Emboss and Deboss past the face and keeps the depth positive", () => {
    const { d, p } = plateEmboss(30);
    const g = embossArrow(p, d)!;
    expect(depthDragTo({ geom: g, mode: "emboss" }, 0, onArrow(g, -7.4), false)).toEqual({ depth: "0.75 mm", mode: "deboss" });
    const back = embossArrow(p, { ...d, mode: "deboss" })!;
    expect(depthDragTo({ geom: back, mode: "deboss" }, 0, onArrow(back, -12), false)).toEqual({ depth: "1.20 mm", mode: "emboss" });
    expect(depthDragTo({ geom: back, mode: "deboss" }, 0, onArrow(back, 12), false)).toEqual({ depth: "1.20 mm", mode: "deboss" });
  });
});
