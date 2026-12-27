// solid.mirror of bodies (upstream solidcraft b01cd9515700, crates/engine/src/cmd/features.rs mirror, crates/doc/src/eval.rs
// Mirror): each body's reflection in a plane, a body of its own step, or joined to the body itself with `combine`.
// The upstream oracle case is tests/oracle/54-mirror-body-fillets (tests/oracle.test.ts).

import { describe, expect, it } from "vitest";
import { parseLog, serializeLog } from "../src/log/file.js";
import type { Vec3 } from "../src/kernel/types.js";
import { loadableCommands, loadedParamsError, PilotCadOps, type MirrorParams, type OpResult } from "../src/ops/cadops.js";
import { stlBinary } from "../src/ops/stl.js";
import { weldMesh } from "../src/mesh/trimesh.js";
import { box, expectClose, kernel, meta, must, refused, solver } from "./support.js";

const fresh = () => new PilotCadOps(kernel, solver);
const mirror = (ops: PilotCadOps, params: MirrorParams, intent = "mirror it") => ops.solid.mirror(params, meta(ops, intent));
const measures = (ops: PilotCadOps, name: string) => ops.getState().bodies.find((b) => b.name === name)!.measures;
const names = (ops: PilotCadOps) => ops.getState().bodies.map((b) => b.name);
const stepOf = (ops: PilotCadOps, id: string) => ops.getState().steps.find((s) => s.stepId === id)!;

function expectBox(ops: PilotCadOps, name: string, min: Vec3, max: Vec3): void {
  const m = measures(ops, name);
  expectClose(m.bbox.min, min, 1e-6);
  expectClose(m.bbox.max, max, 1e-6);
}

function expectReopens(ops: PilotCadOps): void {
  const parsed = parseLog(serializeLog(ops.entries(), "2026-12-22T00:00:00.000Z"), loadableCommands(), loadedParamsError);
  if (!parsed.ok) throw new Error(parsed.error.what);
  const cold = PilotCadOps.fromEntries(kernel, solver, parsed.log.entries.map((r) => r.entry));
  expect(cold.getState().steps.map((s) => [s.stepId, s.status])).toEqual(ops.getState().steps.map((s) => [s.stepId, s.status]));
  expect(cold.getState().bodies).toEqual(ops.getState().bodies);
}

/** Extrudes a small rectangle on a face of `step`, joined to `name`: it builds only when the face is found. */
function joinOn(ops: PilotCadOps, step: string, role: string, name: string): OpResult {
  must(ops.sketch.create({ plane: { face: { step, role } } }, meta(ops, "a sketch on the face")));
  must(ops.execute("sketch.project", { refs: [{ face: { step, role } }] }, meta(ops, "its outline")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  return must(ops.solid.extrude({ distance: 5, operation: "join", targets: [name] }, meta(ops, "thicken it")));
}

describe("solid.mirror", () => {
  it("makes the reflection a new body of the step, in each of the plane's forms", () => {
    const planes: [MirrorParams["plane"], Vec3, Vec3][] = [
      ["YZ", [-50, 5, 0], [-10, 35, 20]],
      ["XZ", [10, -35, 0], [50, -5, 20]],
      ["XY", [10, 5, -20], [50, 35, 0]],
      [{ origin: [60, 0, 0], normal: [2, 0, 0] }, [70, 5, 0], [110, 35, 20]],
      [{ normal: [0, 0, -1] }, [10, 5, -20], [50, 35, 0]],
      [{ origin: [0, 0, 20], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, [10, 5, 20], [50, 35, 40]],
      // Through the origin at 45°: x and y trade places.
      [{ origin: [0, 0, 0], normal: [1, -1, 0] }, [5, 10, 0], [35, 50, 20]],
    ];
    for (const [plane, min, max] of planes) {
      const ops = fresh();
      box(ops, { p0: [10, 5], p1: [50, 35] });
      const r = must(mirror(ops, { bodies: ["Box"], plane }));
      expect(r.created_bodies).toEqual(["Box (2)"]);
      expectBox(ops, "Box", [10, 5, 0], [50, 35, 20]);
      expectBox(ops, "Box (2)", min, max);
      expect(measures(ops, "Box (2)").volume_mm3).toBeCloseTo(24000, 5);
      expectReopens(ops);
    }
  });

  it("mirrors in a flat face, which it follows, and names the image's faces after itself", () => {
    const ops = fresh();
    const { extrude } = box(ops);
    const right = stepOf(ops, extrude.feature).topology!.faces.find((f) => f.normal[0] > 0.9)!.role;
    const m = must(mirror(ops, { bodies: ["Box"], plane: { face: { step: extrude.feature, role: right } }, name: "Image" }));
    expectBox(ops, "Image", [40, 0, 0], [80, 30, 20]);
    joinOn(ops, m.feature, "top", "Image");
    expectBox(ops, "Image", [40, 0, 0], [80, 30, 25]);
    // The image's own right wall now faces the plane's other side: it is at 40, where the source's is.
    expect(stepOf(ops, m.feature).topology!.faces.find((f) => f.role === right)!.center[0]).toBeCloseTo(40, 9);
    must(ops.amend(extrude.feature, { name: "Base", distance: 30 }, meta(ops, "taller, renamed")));
    must(ops.amend(m.feature, { name: "Twin" }, meta(ops, "renamed")));
    expectBox(ops, "Twin", [40, 0, 0], [80, 30, 35]);
    must(ops.amend(m.feature, { plane: "YZ" }, meta(ops, "another plane")));
    expectBox(ops, "Twin", [-40, 0, 0], [0, 30, 35]);
    expectReopens(ops);
  });

  it("joins the image to its own body with combine: the body keeps its name and its faces' names", () => {
    const ops = fresh();
    const { extrude } = box(ops);
    const m = must(mirror(ops, { bodies: ["Box"], plane: { origin: [30, 0, 0], normal: [1, 0, 0] }, combine: true }));
    expect(names(ops)).toEqual(["Box"]);
    expect(m.changed_bodies).toEqual(["Box"]);
    expect(measures(ops, "Box").volume_mm3).toBeCloseTo(60 * 30 * 20, 4);
    expectBox(ops, "Box", [0, 0, 0], [60, 30, 20]);
    const roles = m.faces!.map((f) => f.role);
    expect(new Set(roles).size).toBe(roles.length);
    // Both the body's own left wall and the image's are there to name.
    const left = stepOf(ops, extrude.feature).topology!.faces.find((f) => f.normal[0] < -0.9)!.role;
    joinOn(ops, extrude.feature, left, "Box");
    expectBox(ops, "Box", [-5, 0, 0], [60, 30, 20]);
    joinOn(ops, m.feature, `${m.feature}:${extrude.feature}:${left}`, "Box");
    expectBox(ops, "Box", [-5, 0, 0], [65, 30, 20]);
    expectReopens(ops);
  });

  it("mirrors a mirrored body again without two faces of one name, and several bodies a step each", () => {
    const ops = fresh();
    box(ops);
    must(mirror(ops, { bodies: ["Box"], plane: { origin: [30, 0, 0], normal: [1, 0, 0] }, combine: true }));
    const again = must(mirror(ops, { bodies: ["Box"], plane: { origin: [0, 20, 0], normal: [0, 1, 0] }, combine: true }));
    const roles = again.faces!.map((f) => f.role);
    expect(new Set(roles).size).toBe(roles.length);
    expect(measures(ops, "Box").volume_mm3).toBeCloseTo(60 * 40 * 20, 4);
    // The image is clear of the body: one body in two pieces, and the step says so.
    const apart = must(mirror(ops, { bodies: ["Box"], plane: { origin: [100, 0, 0], normal: [1, 0, 0] }, combine: true }));
    expect(apart.warnings.join(" ")).toMatch(/2 .*pieces/);
    box(ops, { name: "B", p0: [0, 100], p1: [10, 110] });
    const both = must(mirror(ops, { bodies: ["Box", "B"], plane: "XY" }));
    expect(both.created_bodies).toEqual(["Box (2)", "B (2)"]);
    must(ops.undo(meta(ops, "back")));
    expect(names(ops)).toEqual(["Box", "B"]);
    expectReopens(ops);
  });

  it("turns a cosmetic thread's hand on the image", () => {
    const ops = fresh();
    box(ops);
    must(ops.solid.hole({ position: [20, 15, 20], direction: [0, 0, -1], depth: 10, thread: "M6x1", series: "iso_metric_coarse", targets: ["Box"] }, meta(ops, "a tapped hole")));
    must(mirror(ops, { bodies: ["Box"], plane: "YZ" }));
    const hands = () => ops.getState().threads!.map((t) => [t.body, t.axis_point[0], t.hand]);
    expect(hands()).toEqual([["Box", 20, "right"], ["Box (2)", -20, "left"]]);
    must(ops.undo(meta(ops, "back")));
    must(mirror(ops, { bodies: ["Box"], plane: "YZ", combine: true }));
    expect(hands()).toEqual([["Box", 20, "right"], ["Box", -20, "left"]]);
  });

  it("takes the plane in the active component, and another component's face or body where it stands", () => {
    const ops = fresh();
    must(ops.component.create({ name: "Part", transform: [1, 0, 0, 100, 0, 1, 0, 0, 0, 0, 1, 0] }, meta(ops, "a placed part")));
    const { extrude } = box(ops, { name: "Inner" });
    must(mirror(ops, { bodies: ["Inner"], plane: "YZ" }));
    expectBox(ops, "Inner (2)", [-40, 0, 0], [0, 30, 20]);
    must(ops.component.activate({ component: "root" }, meta(ops, "the design")));
    // The design's own YZ plane is 100 mm from the part's.
    must(mirror(ops, { bodies: ["Inner"], plane: "YZ", name: "Far" }));
    expectBox(ops, "Far", [-140, 0, 0], [-100, 30, 20]);
    const left = stepOf(ops, extrude.feature).topology!.faces.find((f) => f.normal[0] < -0.9)!.role;
    box(ops, { name: "Own", p0: [0, 0], p1: [10, 10] });
    must(mirror(ops, { bodies: ["Own"], plane: { face: { step: extrude.feature, role: left } }, name: "Across" }));
    expectBox(ops, "Across", [190, 0, 0], [200, 10, 20]);
    expectReopens(ops);
  });

  // Upstream's cases for the Mirror dialog's starting operation (patterns_tests.rs mirror_meets at b01cd951).
  it("says in a preview whether an image touches or overlaps the body it was made from", () => {
    const ops = fresh();
    box(ops, { name: "Block", p0: [0, 0], p1: [10, 10], distance: 10 });
    const meets = (plane: MirrorParams["plane"], bodies = ["Block"]) => must(ops.preview((m) => ops.solid.mirror({ bodies, plane }, m))).mirrorMeets;
    const at = (x: number, normal: Vec3 = [1, 0, 0]) => ({ origin: [x, 0, 0] as Vec3, normal });
    expect([30, 10, 7, 0, -30].map((x) => meets(at(x)))).toEqual([false, true, true, true, false]);
    expect([30, 10, 0, -30].map((x) => meets(at(x, [-2, 0, 0])))).toEqual([false, true, true, false]);
    // Square to (1, 1, 0), the box reaches x + y = 20 at its far edge.
    expect([20, 20.01, 25].map((x) => meets(at(x, [1, 1, 0])))).toEqual([true, false, false]);
    // A round body on a slant is read by its own reach, not by its box, whose corner goes further.
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    must(ops.execute("sketch.circle.center", { center: [100, 0], diameter: 20 }, meta(ops, "a circle")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 10, name: "Round", operation: "new" }, meta(ops, "a round body")));
    const reach = 100 + 10 * Math.SQRT2;
    expect([reach - 0.01, reach + 0.01].map((x) => meets(at(x, [1, 1, 0]), ["Round"]))).toEqual([true, false]);
    expect(meets(at(10), ["Round", "Block"])).toBe(true); // one of several is enough
    // A joined mirror and any other command have no answer, and asking lands nothing.
    const revision = ops.getState().revision;
    expect(must(ops.preview((m) => ops.solid.mirror({ bodies: ["Block"], plane: at(10), combine: true }, m))).mirrorMeets).toBeUndefined();
    expect(must(ops.preview((m) => ops.solid.move({ bodies: ["Block"], translate: [1, 0, 0], copy: true }, m))).mirrorMeets).toBeUndefined();
    expect(ops.getState().revision).toBe(revision);
  });

  it("reads a placed body against the plane where both stand", () => {
    const ops = fresh();
    must(ops.component.create({ name: "Frame", transform: [1, 0, 0, 100, 0, 1, 0, 0, 0, 0, 1, 0] }, meta(ops, "a placed frame")));
    box(ops, { name: "Leg", p0: [-5, 0], p1: [5, 10], distance: 10 });
    const meets = (plane: MirrorParams["plane"]) => must(ops.preview((m) => ops.solid.mirror({ bodies: ["Leg"], plane }, m))).mirrorMeets;
    expect(meets("YZ")).toBe(true); // the frame's own YZ cuts the leg
    must(ops.component.activate({ component: "root" }, meta(ops, "the design")));
    expect(meets("YZ")).toBe(false);
    expect(meets({ origin: [95, 0, 0], normal: [1, 0, 0] })).toBe(true);
  });

  it("refuses what it cannot do, by name, and lands nothing", () => {
    const ops = fresh();
    const { extrude } = box(ops);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a pin's sketch")));
    must(ops.execute("sketch.circle.center", { center: [100, 0], diameter: 10 }, meta(ops, "a pin")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const pin = must(ops.solid.extrude({ distance: 5, name: "Pin" }, meta(ops, "a pin")));
    const wall = pin.faces!.find((f) => f.role.startsWith("side:"))!.role;
    const revision = ops.getState().revision;
    const no = (params: Record<string, unknown>, why: RegExp) => expect(refused(ops.execute("solid.mirror", params, meta(ops, "bad")), "BadParams").what).toMatch(why);
    no({ plane: "YZ" }, /bodies/);
    no({ bodies: ["Box"] }, /plane/);
    no({ bodies: ["Box"], plane: "Mid Plane1" }, /a construction plane by its step id or name \(none yet\)/);
    no({ bodies: ["Box"], plane: { origin: [0, 0, 0], normal: [0, 0, 0] } }, /plane/);
    no({ bodies: ["Box"], plane: { face: { step: pin.feature, role: wall } } }, /flat face/);
    no({ bodies: ["Box"], plane: "YZ", combine: "yes" }, /combine/);
    no({ bodies: ["Box"], plane: "YZ", combine: true, name: "Other" }, /name.*with combine/);
    no({ bodies: ["Box"], plane: "YZ", features: [extrude.feature] }, /mirroring features is not ported/);
    no({ bodies: ["Box"], plane: "YZ", components: ["Part"] }, /component\.mirror/);
    no({ bodies: ["Box"], plane: "YZ", placements: [] }, /placements/);
    expect(ops.getState().revision).toBe(revision);
  });

  it("refuses to join a surface body to its image, and a plane of its own step or a later one", () => {
    const ops = fresh();
    const { extrude } = box(ops);
    const image = must(mirror(ops, { bodies: ["Box"], plane: { face: { step: extrude.feature, role: "top" } }, name: "Image" }));
    const later = box(ops, { p0: [200, 0], p1: [210, 10], distance: 5, name: "Later" }).extrude;
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    must(ops.sketch.rectangleTwoPoint({ p0: [300, 0], p1: [310, 10] }, meta(ops, "the outline")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.surface.extrude({ distance: 10, name: "Tube" }, meta(ops, "an open tube")));
    const revision = ops.getState().revision;
    for (const step of [image.feature, later.feature]) {
      expect(refused(ops.amend(image.feature, { plane: { face: { step, role: "top" } } }, meta(ops, "bad")), "BadParams").what).toMatch(/before/);
    }
    expect(refused(mirror(ops, { bodies: ["Tube"], plane: "YZ", combine: true }), "BadParams").what).toMatch(/surface/);
    expect(ops.getState().revision).toBe(revision);
  });

  it("reads a face it is given instead where that face's component stands, and stays there when the component moves", () => {
    const ops = fresh();
    // A part placed at x, with a box in it: the box's step and its left face.
    const part = (name: string, x: number) => {
      must(ops.component.create({ name, transform: [1, 0, 0, x, 0, 1, 0, 0, 0, 0, 1, 0] }, meta(ops, `part ${name}`)));
      const { extrude } = box(ops, { name: `${name} box` });
      const role = stepOf(ops, extrude.feature).topology!.faces.find((f) => f.normal[0] < -0.9)!.role;
      if (name !== "P") must(ops.component.activate({ component: "root" }, meta(ops, "the design")));
      return { step: extrude.feature, role };
    };
    const a = part("A", 1000), b = part("B", 300);
    part("P", 100);
    const image = must(mirror(ops, { bodies: ["P box"], plane: { face: a }, name: "Image" }));
    // In P's coordinates A's left face stands at x = 900 and B's at x = 200.
    expectBox(ops, "Image", [1760, 0, 0], [1800, 30, 20]);
    must(ops.retract(a.step, meta(ops, "A's box is gone")));
    const c = ops.getState().conflicts.find((x) => x.ownerStep === image.feature)!;
    must(ops.resolve(c.conflictKey, { rebind: b }, meta(ops, "in B's face")));
    expectBox(ops, "Image", [360, 0, 0], [400, 30, 20]);
    must(ops.occurrence.move({ occurrence: "B:1", translate: [50, 0, 0], move_grounded: true }, meta(ops, "B elsewhere")));
    expectBox(ops, "Image", [360, 0, 0], [400, 30, 20]);
    expectReopens(ops);
  });

  it("finds its plane again on another face when the one it mirrored in is gone", () => {
    const ops = fresh();
    const { extrude } = box(ops);
    const other = box(ops, { p0: [100, 0], p1: [110, 10], distance: 5, name: "Other" }).extrude;
    const image = must(mirror(ops, { bodies: ["Box"], plane: { face: { step: other.feature, role: "top" } }, name: "Image" }));
    expectBox(ops, "Image", [0, 0, -10], [40, 30, 10]);
    must(ops.retract(other.feature, meta(ops, "not this one")));
    const c = ops.getState().conflicts.find((x) => x.ownerStep === image.feature)!;
    expect(c.ref).toEqual({ step: other.feature, role: "top" });
    must(ops.resolve(c.conflictKey, { rebind: { step: extrude.feature, role: "top" } }, meta(ops, "in its own top")));
    expect(stepOf(ops, image.feature).status).toBe("ok");
    expectBox(ops, "Image", [0, 0, 20], [40, 30, 40]);
    expectReopens(ops);
  });
});

describe("a mesh body", () => {
  const scan = () => {
    const c = (i: number): number[] => [i & 1 ? 10 : 0, i & 2 ? 10 : 0, i & 4 ? 10 : 0];
    const positions = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]].flatMap(([a, b, d, e]) => [a, b, d, a, d, e].flatMap((i) => c(i!)));
    const ops = new PilotCadOps(kernel, solver);
    const { asset } = must(ops.addAsset(stlBinary([weldMesh(positions, Array.from({ length: positions.length / 3 }, (_, i) => i), 0)], "Scan").bytes));
    must(ops.execute("file.insert_mesh", { path: asset, name: "Scan", units: "mm", gap: 0 }, meta(ops, "a scan")));
    return ops;
  };

  it("moves, is copied and is mirrored, its faces outside out, and is not joined to its image", () => {
    const ops = scan();
    must(ops.execute("solid.move", { bodies: ["Scan"], translate: [5, 0, 0], axis: [0, 0, 1], angle: 90 }, meta(ops, "move the scan")));
    must(ops.execute("solid.move", { bodies: ["Scan"], translate: [0, 0, 20], copy: true }, meta(ops, "copy the scan")));
    must(ops.execute("solid.mirror", { bodies: ["Scan"], plane: "XY" }, meta(ops, "mirror the scan")));
    const got = ops.getState().bodies.map((b) => [b.name, Math.round(b.measures.volume_mm3!), b.measures.bbox.min.map((x) => Math.round(x)), b.measures.bbox.max.map((x) => Math.round(x))]);
    expect(got).toEqual([
      ["Scan", 1000, [-5, 0, 0], [5, 10, 10]],
      ["Scan (2)", 1000, [-5, 0, 20], [5, 10, 30]],
      ["Scan (3)", 1000, [-5, 0, -10], [5, 10, 0]],
    ]);
    // It touches the plane, but a mesh is never joined.
    expect(must(ops.preview((m) => ops.solid.mirror({ bodies: ["Scan"], plane: "XY" }, m))).mirrorMeets).toBe(false);
    expect(refused(ops.execute("solid.mirror", { bodies: ["Scan"], plane: "XY", combine: true }, meta(ops, "join the image")), "BadParams").what).toMatch(/mesh body/);
  });
});
