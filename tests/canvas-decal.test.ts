// canvas.decal, an image on a body's flat face, and canvas.insert's face picked by a point (`plane: {face: [x, y, z]}`),
// ported from solidcraft crates/engine/src/cmd/sketch_canvas.rs (add_decal, place) and sketch_face.rs (the face picked by
// a point) at 0d753a903ace19a2d8c0ddee6f98d845df70b223. The cases are upstream's tests (names cited) called through
// PilotCadOps as an agent would, with upstream's points and sizes; and NuoCAD's own: the step a decal lands as, and the
// face it records by its step and role.

import { describe, expect, it } from "vitest";
import { PilotCadOps, type OpResult } from "../src/ops/cadops.js";
import type { CanvasView } from "../src/ops/canvas.js";
import type { Vec3 } from "../src/kernel/types.js";
import { agentCall } from "./agent-call.js";
import { box, kernel, meta, must, refused, solver } from "./support.js";

/** A PNG's header as upstream's tests write it (sketch_canvas.rs png). */
function png(w: number, h: number, salt = 0): Uint8Array {
  const b = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52];
  for (const v of [w, h]) b.push((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255);
  b.push(8, 6, 0, 0, 0, 0, 0, 0, salt & 255);
  return new Uint8Array(b);
}

const near = (a: readonly number[], b: readonly number[], tol = 1e-6) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!) < tol;
const fresh = () => new PilotCadOps(kernel, solver);
const asset = (ops: PilotCadOps, w: number, h: number, salt = 0) => must(ops.addAsset(png(w, h, salt))).asset;
const run = (ops: PilotCadOps, id: string, params: Record<string, unknown>) => agentCall(ops, id, params, meta(ops, id)) as ReturnType<PilotCadOps["execute"]>;
const decal = (ops: PilotCadOps, params: Record<string, unknown>): OpResult => must(run(ops, "canvas.decal", params));
const canvases = (ops: PilotCadOps): CanvasView[] => ops.getState().canvases as CanvasView[];
const canvas = (ops: PilotCadOps, id: string): CanvasView => canvases(ops).find((c) => c.id === id)!;
const middle = (c: CanvasView): Vec3 => c.corners.reduce<Vec3>((m, k) => [m[0] + k[0] / 4, m[1] + k[1] / 4, m[2] + k[2] / 4], [0, 0, 0]);
const logged = (ops: PilotCadOps, stepId: string) => ops.entries().map((r) => r.entry).find((e) => e.kind === "op" && e.stepId === stepId);

/** A rod: a circle of radius 10 extruded 10 up (upstream's solid.cylinder of radius 10, height 10). */
function rod(ops: PilotCadOps): OpResult {
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
  must(ops.sketch.circleCenter({ center: [0, 0], radius: 10 } as never, meta(ops, "a circle")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  return must(ops.solid.extrude({ distance: 10, name: "Rod" }, meta(ops, "a rod")));
}

describe("canvas.decal (upstream add_decal)", () => {
  // Value: protects=a decal lands on the flat face at its point, centred there, opaque and named Decal<n>, as one
  // canvas.insert step that names the face by its step and role; fails_when=the point is recorded instead of the face,
  // the decal takes a canvas's half opacity or name, or it lands as a step replay cannot run; why_new=canvas.decal comes
  // into scope (owner, 2026-12-14); seam=cadops.ts insertDecal through agentCall; no_claim=how the viewport draws it.
  it("places an opaque image centred on the face at the point, landed as a canvas.insert step on the face's role", () => {
    const ops = fresh();
    // upstream canvas_insert_edit_calibrate_save: "A decal on the top face of a box."
    const made = box(ops, { p1: [30, 30], distance: 10 }).extrude;
    const r = decal(ops, { path: asset(ops, 10, 10), face: [15, 15, 10], width: 20 });
    expect(r.canvas).toBe(r.feature);
    expect(r.name).toBe("Decal1");
    const c = canvas(ops, r.canvas!);
    expect(c.opacity).toBe(1);
    expect(c.plane.normal).toEqual([0, 0, 1]);
    expect(near(middle(c), [15, 15, 10])).toBe(true);
    expect(c.width).toBe(20);
    const entry = logged(ops, r.feature);
    expect(entry?.kind === "op" && entry.command).toBe("canvas.insert");
    expect(entry?.kind === "op" && entry.params).toMatchObject({ plane: { face: { step: made.feature, role: "top" } }, at: [15, 15, 10], opacity: 1, name: "Decal1" });
    // The next decal is Decal2; an opacity and a name the call gives are kept.
    expect(decal(ops, { path: asset(ops, 10, 10), face: [5, 5, 10] }).name).toBe("Decal2");
    const faint = decal(ops, { path: asset(ops, 10, 10), face: [5, 5, 10], opacity: 0.3, name: "Faint" });
    expect(canvas(ops, faint.canvas!)).toMatchObject({ name: "Faint", opacity: 0.3 });
    // One undo takes a decal back.
    must(ops.undo(meta(ops, "undo")));
    expect(canvases(ops).map((x) => x.name)).toEqual(["Decal1", "Decal2"]);
  });

  // upstream canvases_on_faces_follow_geometry_edits_and_reopen: the decal and a canvas on the same face, by a point.
  it("follows its face through an amend of the body, undo, redo and a fresh replay of the log", () => {
    const ops = fresh();
    const made = box(ops, { p1: [40, 30], distance: 10, name: "Block" }).extrude;
    decal(ops, { path: asset(ops, 40, 20), face: [20, 15, 10], name: "Decal", width: 20 });
    must(run(ops, "canvas.insert", { path: asset(ops, 40, 20, 1), plane: { face: [20, 15, 10] }, name: "Face", width: 20 }));
    must(run(ops, "canvas.insert", { path: asset(ops, 40, 20, 2), plane: { face: [20, 15, 10] }, offset: 2, name: "Offset", width: 20 }));
    const zs = (o: PilotCadOps) => Object.fromEntries(canvases(o).map((c) => [c.name, c.corners.map((k) => k[2])]));
    expect(zs(ops)).toEqual({ Decal: [10, 10, 10, 10], Face: [10, 10, 10, 10], Offset: [12, 12, 12, 12] });
    must(ops.amend(made.feature, { distance: 14 }, meta(ops, "taller")));
    expect(zs(ops)).toEqual({ Decal: [14, 14, 14, 14], Face: [14, 14, 14, 14], Offset: [16, 16, 16, 16] });
    expect(near(middle(canvases(ops)[0]!), [20, 15, 14])).toBe(true);
    must(ops.undo(meta(ops, "back")));
    expect(zs(ops)["Decal"]).toEqual([10, 10, 10, 10]);
    must(ops.redo(meta(ops, "again")));
    const again = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((r) => r.entry));
    expect(canvases(again)).toEqual(canvases(ops));
  });

  // upstream a_decal_on_a_curved_face_says_the_face_is_curved (#18422)
  it("says a curved face is curved and a point on no face is on none; the flat end still takes a decal", () => {
    const ops = fresh();
    rod(ops);
    const a = asset(ops, 10, 10);
    const revision = ops.getState().revision;
    const curved = refused(run(ops, "canvas.decal", { path: a, face: [10, 0, 5], width: 5 }), "BadParams").what;
    expect(curved).toContain("curved or is not an exact plane");
    expect(curved).not.toContain("no longer exists");
    const nowhere = refused(run(ops, "canvas.decal", { path: a, face: [100, 100, 100], width: 5 }), "BadParams").what;
    expect(nowhere).toContain("no face of a body is at [100, 100, 100]");
    expect(ops.getState().revision).toBe(revision);
    expect(canvas(ops, decal(ops, { path: a, face: [0, 0, 10], width: 5 }).canvas!).plane.normal).toEqual([0, 0, 1]);
  });

  // upstream ambiguous_pick: a point where two faces meet names neither.
  it("refuses a point on the edge between two faces as ambiguous", () => {
    const ops = fresh();
    box(ops, { p1: [40, 30], distance: 10, name: "Block" });
    const what = refused(run(ops, "canvas.decal", { path: asset(ops, 10, 10), face: [20, 0, 10] }), "BadParams").what;
    expect(what).toContain("the face pick [20, 0, 10] is ambiguous: it is on two faces of Block, where they meet");
  });

  it("takes the face as sketch.create's plane names it, and refuses a face that is neither a point nor a face", () => {
    const ops = fresh();
    const made = box(ops, { p1: [40, 30], distance: 10 }).extrude;
    const a = asset(ops, 10, 10);
    const side = made.faces!.find((f) => f.role.startsWith("side"))!;
    const r = decal(ops, { path: a, face: { face: { step: made.feature, role: side.role } }, at: [5, 0, 5], width: 4 });
    expect(near(middle(canvas(ops, r.canvas!)), [5, 0, 5])).toBe(true);
    expect(canvas(ops, decal(ops, { path: a, face: { face: [20, 15, 10] } }).canvas!).plane.normal).toEqual([0, 0, 1]);
    for (const face of [undefined, "top", [1, 2], { step: made.feature, role: "top" }, { face: [1, 2, 3], fixed: true }]) {
      expect(refused(run(ops, "canvas.decal", { path: a, ...(face === undefined ? {} : { face }) }), "BadParams").what).toContain("/face");
    }
    expect(refused(run(ops, "canvas.decal", { path: a, face: [20, 15, 10], plane: "XY" }), "BadParams").what).toContain("/plane");
    expect(refused(run(ops, "canvas.decal", { path: a, face: [20, 15, 10], width: 0 }), "BadParams").what).toContain("/width");
    expect(refused(run(ops, "canvas.decal", { path: `assets/${"0".repeat(64)}.png`, face: [20, 15, 10] }), "BadParams").what).toContain("canvas.decal: /path");
  });

  // upstream frame_sketch_anchors_an_image_where_it_lies (on a decal, turned and mirrored)
  it("is framed where it lies, by canvas.frame_sketch and by `frame`", () => {
    for (const flip of [false, true]) {
      const ops = fresh();
      box(ops, { p1: [40, 30], distance: 10 });
      const id = decal(ops, { path: asset(ops, 40, 20), face: [20, 15, 10], width: 20, angle: 30, flip }).canvas!;
      const before = canvas(ops, id).corners;
      const framed = must(run(ops, "canvas.frame_sketch", { canvas: id }));
      const c = canvas(ops, id);
      expect(c.anchor?.sketch).toBe(framed.sketch);
      c.corners.forEach((p, i) => expect(near(p, before[i]!), `flip ${flip}: corner ${i}`).toBe(true));
    }
    // framed_canvas_commands_continue_the_model_sketch: `frame: true` with no sketch open frames it in a new sketch.
    const ops = fresh();
    box(ops, { p1: [40, 30], distance: 10 });
    const r = decal(ops, { path: asset(ops, 40, 20), face: [20, 15, 10], width: 10, frame: true });
    expect(r.frame?.sketch).toBeTruthy();
    expect(canvas(ops, r.canvas!).anchored).toBe(true);
  });
});
