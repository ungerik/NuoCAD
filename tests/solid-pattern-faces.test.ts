// solid.pattern.rectangular and solid.pattern.circular of picked faces: the pocket, hole or boss they close in, cut from
// its body or joined to it again (upstream solidcraft 0b976da3bc24, crates/doc/src/eval_pattern_faces.rs; the designs, the
// volumes and the refusals are those of crates/engine/src/cmd/patterns_tests.rs). What the kernel makes of the faces is in
// face-set-tool.test.ts. What NuoCAD adds: a face of a copy is named by the copy's place (step K5 of
// docs/plans/2026-11-18-extensions-mesh-assemblies.md).

import { describe, expect, it, vi } from "vitest";
import type { Vec3 } from "../src/kernel/types.js";
import type { EntityRef } from "../src/log/document.js";
import { PilotCadOps, type OpResult } from "../src/ops/cadops.js";
import { kernel, meta, must, reopened, solver } from "./support.js";

type P = Record<string, unknown>;
const RECT = "solid.pattern.rectangular", RING = "solid.pattern.circular";
const run = (ops: PilotCadOps, id: string, p: P): OpResult => must(ops.execute(id, p, meta(ops, id)));
const tried = (ops: PilotCadOps, id: string, p: P) => ops.execute(id, p, meta(ops, id));
const amended = (ops: PilotCadOps, step: string, p: P): OpResult => must(ops.amend(step, p, meta(ops, "change it")));
const message = (r: ReturnType<typeof tried>): string => (r.ok ? "it landed" : JSON.stringify(r.error));
const body = (ops: PilotCadOps, name = "Plate") => ops.getState().bodies.find((b) => b.name === name)!;
const volume = (ops: PilotCadOps, name = "Plate") => body(ops, name).measures.volume_mm3!;
const faceCount = (ops: PilotCadOps, name = "Plate") => body(ops, name).measures.faces;
const stepOf = (ops: PilotCadOps, id: string) => ops.getState().steps.find((s) => s.stepId === id)!;

/** The plate of the tests, 120 x 120 x 10 (144000 mm³), centred on the origin. */
function plate(name = "Plate"): PilotCadOps {
  const ops = new PilotCadOps(kernel, solver);
  run(ops, "solid.box", { length: 120, width: 120, height: 10, corner: [-60, -60, 0], name });
  return ops;
}

/** The faces of step `step` whose middles lie at `points`. */
function at(ops: PilotCadOps, step: string, points: Vec3[]): EntityRef[] {
  const faces = stepOf(ops, step).topology!.faces;
  return points.map((p) => {
    const f = faces.filter((x) => Math.hypot(x.center[0] - p[0], x.center[1] - p[1], x.center[2] - p[2]) < 1e-6);
    expect(f.length, `${JSON.stringify(p)} of ${faces.map((x) => `${x.role} ${x.center.join(",")}`).join("; ")}`).toBe(1);
    return { step, role: f[0]!.role };
  });
}

/** The plate with a 20 x 10 pocket 4 deep at (40, 0): 143200 mm³, 11 faces. */
function withPocket(): { ops: PilotCadOps; pocket: string; sketch: string; faces: EntityRef[] } {
  const ops = plate();
  const sketch = run(ops, "sketch.create", { plane: { origin: [0, 0, 10], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }).feature!;
  run(ops, "sketch.rectangle.center", { center: [40, 0], corner: [50, 5] });
  run(ops, "sketch.finish", {});
  const pocket = run(ops, "solid.extrude", { distance: 4, direction: "negative", operation: "cut" }).feature!;
  return { ops, pocket, sketch, faces: at(ops, pocket, [[40, 0, 6], [30, 0, 8], [50, 0, 8], [40, -5, 8], [40, 5, 8]]) };
}

/** The plate with a 10 x 10 x 5 boss at (40, 0): 144500 mm³, 11 faces. */
function withBoss(): { ops: PilotCadOps; boss: string; faces: EntityRef[] } {
  const ops = plate();
  const boss = run(ops, "solid.box", { length: 10, width: 10, height: 5, corner: [35, -5, 10], operation: "join" }).feature!;
  return { ops, boss, faces: at(ops, boss, [[40, 0, 15], [35, 0, 12.5], [45, 0, 12.5], [40, -5, 12.5], [40, 5, 12.5]]) };
}

describe("a pattern of picked faces", () => {
  it("cuts a pocket again at every place", () => {
    const ring = withPocket();
    expect(run(ring.ops, RING, { faces: ring.faces, axis: "Z", count: 6 }).warnings).toEqual([]);
    expect(faceCount(ring.ops)).toBe(36);
    expect(volume(ring.ops)).toBeCloseTo(144000 - 6 * 800, 3);
    const row = withPocket();
    expect(run(row.ops, RECT, { faces: row.faces, dir1: [-1, 0, 0], count1: 3, spacing1: 30 }).warnings).toEqual([]);
    expect(faceCount(row.ops)).toBe(21);
    expect(volume(row.ops)).toBeCloseTo(144000 - 3 * 800, 3);
    expect(row.ops.getState().bodies).toHaveLength(1);
  });

  it("takes the walls of a pocket whose floor alone was picked, and says so", () => {
    const { ops, faces } = withPocket();
    const r = run(ops, RING, { faces: [faces[0]!], axis: "Z", count: 6 });
    expect(r.warnings.join()).toContain("also copied 4 more faces of the same pocket or boss, which the picked faces need to close");
    expect(faceCount(ops)).toBe(36);
    expect(volume(ops)).toBeCloseTo(144000 - 6 * 800, 3);
  });

  it("joins a boss again at every place", () => {
    const { ops, faces } = withBoss();
    expect(run(ops, RING, { faces, axis: "Z", count: 4 }).warnings).toEqual([]);
    expect(faceCount(ops)).toBe(26);
    expect(volume(ops)).toBeCloseTo(144000 + 4 * 500, 3);
  });

  it("copies the round boss or the blind hole a wall belongs to", () => {
    for (const [solid, change] of [[{ height: 5, radius: 5, base: [40, 0, 10], operation: "join" }, 125 * Math.PI], [{ height: 4, radius: 3, base: [40, 0, 6], operation: "cut" }, -36 * Math.PI]] as [P, number][]) {
      const ops = plate();
      const step = run(ops, "solid.cylinder", solid).feature!;
      const wall = stepOf(ops, step).topology!.faces.find((f) => f.role.endsWith(":side") || f.role.includes("wall"))!;
      run(ops, RING, { faces: [{ step, role: wall.role }], axis: "Z", count: 6 });
      expect(volume(ops)).toBeCloseTo(144000 + 6 * change, 2);
    }
  });

  it("follows its pocket when the depth changes, and is the same reopened", () => {
    const { ops, pocket, faces } = withPocket();
    run(ops, RING, { faces, axis: "Z", count: 6 });
    amended(ops, pocket, { distance: 6 });
    expect(faceCount(ops)).toBe(36);
    expect(volume(ops)).toBeCloseTo(144000 - 6 * 1200, 3);
    const again = reopened(ops);
    expect(volume(again)).toBeCloseTo(volume(ops), 6);
    expect(again.getState().conflicts).toEqual([]);
  });

  it("cuts off a copy that runs over the edge, and counts the ones outside", () => {
    const over = withPocket();
    run(over.ops, RECT, { faces: over.faces, dir1: [1, 0, 0], count1: 2, spacing1: 25 });
    // Upstream's CLI: 143000 mm³ and 15 faces.
    expect(volume(over.ops)).toBeCloseTo(143000, 3);
    expect(faceCount(over.ops)).toBe(15);
    const out = withPocket();
    const r = run(out.ops, RECT, { faces: out.faces, dir1: [1, 0, 0], count1: 2, spacing1: 40 });
    expect(r.warnings.join()).toContain("1 of 1 copies fall outside `Plate` and change nothing");
    expect(volume(out.ops)).toBeCloseTo(143200, 3);
    // Side by side with the plate it takes nothing either.
    const beside = withPocket();
    const touching = run(beside.ops, RECT, { faces: beside.faces, dir1: [1, 0, 0], count1: 2, spacing1: 30 });
    expect(touching.warnings.join()).toContain("1 of 1 copies fall outside `Plate` and change nothing");
    expect(volume(beside.ops)).toBeCloseTo(143200, 3);
  });

  it("names its body by the name it has now in what it says", () => {
    const { ops, faces } = withPocket();
    const pattern = run(ops, RECT, { faces, dir1: [1, 0, 0], count1: 2, spacing1: 40 }).feature!;
    amended(ops, ops.getState().steps[0]!.stepId, { name: "Base" });
    expect(stepOf(ops, pattern).warning).toContain("copies fall outside `Base` and change nothing");
  });

  it("works out the picked shape once for a body, a total length among its params too", () => {
    const { ops, faces } = withPocket();
    // The third pocket ends 80 mm from where the first begins.
    run(ops, RECT, { faces, dir1: [-1, 0, 0], count1: 3, distance1: "count_total", extent1: 80 });
    expect(volume(ops)).toBeCloseTo(144000 - 3 * 800, 3);
    const spy = vi.spyOn(kernel, "faceSetTool");
    try {
      run(ops, "solid.box", { length: 5, width: 5, height: 5, corner: [100, 0, 0], name: "Apart" });
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it("refuses what it cannot copy and leaves the design as it was", () => {
    const { ops, faces } = withPocket();
    const other = run(ops, "solid.box", { length: 10, width: 10, height: 10, corner: [100, 0, 0], name: "Other" }).feature!;
    const top: EntityRef = { step: other, role: "+z" };
    const plateTop = at(ops, ops.getState().steps[0]!.stepId, [[0, 0, 10]])[0]!;
    const before = ops.getState().revision, ring = (p: P) => ({ faces, axis: "Z", count: 6, ...p });
    for (const [id, p, words] of [
      [RING, ring({ faces: [plateTop] }), "the picked faces do not close into a pocket or a boss ("],
      [RING, ring({ bodies: ["Plate"] }), "give `faces`, or `bodies`, not both"],
      [RING, ring({ faces: [faces[0], top] }), "the picked faces are on Plate and Other: pick faces of one body, or make one pattern per body"],
      [RING, ring({ join: true }), "`join` is for copied bodies"],
      [RING, ring({ body_names: ["A"] }), "`body_names` is for copied bodies"],
      [RING, ring({ skip: [2] }), "skipping instances is available for features and bodies"],
      [RING, ring({ faces: [] }), "/faces"],
    ] as [string, P, string][]) {
      expect(message(tried(ops, id, p)).replaceAll("\\", ""), words).toContain(words);
      expect(ops.getState().revision).toBe(before);
    }
    const boss = withBoss();
    expect(message(tried(boss.ops, RECT, { faces: boss.faces, dir1: [1, 0, 0], count1: 2, spacing1: 40 }))).toContain("copy 1 of the picked shape does not touch Plate: change the spacing or count so every copy lands on the body");
    expect(volume(boss.ops)).toBeCloseTo(144500, 3);
  });

  // Value: protects=a copy of a boss that only touches its body along an edge is refused, and a pattern whose picked faces an
  // earlier change took away asks for them and comes back with them; fails_when=the boss lands as a loose piece of the body, or the pattern
  // copies other faces or none in silence; why_new=the refusals above are of a boss clear of the body and of wrong params;
  // seam=none; no_claim=none beyond protects.
  it("refuses a boss that would only touch the body along an edge, and says when its faces are gone", () => {
    const boss = withBoss();
    // The boss ends at x = 45, the plate at 60: 25 further it stands beside the plate's upper edge.
    expect(message(tried(boss.ops, RECT, { faces: boss.faces, dir1: [1, 0, 0], count1: 2, spacing1: 25 }))).toContain("a copy of the picked shape only touches Plate along an edge or at a point: change the spacing or count");
    expect(volume(boss.ops)).toBeCloseTo(144500, 3);

    const ops = plate();
    const pocket = run(ops, "solid.box", { length: 20, width: 10, height: 4, corner: [30, -5, 6], operation: "cut" }).feature!;
    const floor = at(ops, pocket, [[40, 0, 6]]);
    const fill = run(ops, "solid.box", { length: 1, width: 1, height: 1, corner: [-50, -50, 10], operation: "join" }).feature!;
    const pattern = run(ops, RECT, { faces: floor, dir1: [-1, 0, 0], count1: 3, spacing1: 30 }).feature!;
    amended(ops, fill, { length: 20, width: 10, height: 4, corner: [30, -5, 6] });
    expect(stepOf(ops, pattern)).toMatchObject({ status: "conflict", error: expect.stringContaining("is no longer on Plate: a later step changed it") });
    expect(volume(ops)).toBeCloseTo(144000, 3);
    amended(ops, fill, { length: 1, width: 1, height: 1, corner: [-50, -50, 10] });
    expect(stepOf(ops, pattern).status).toBe("ok");
    expect(volume(ops)).toBeCloseTo(144001 - 3 * 800, 3);
  });

  it("names a copy's faces by its place, so a reference to one outlives another count", () => {
    const { ops, faces } = withPocket();
    const pattern = run(ops, RECT, { faces, dir1: [-1, 0, 0], count1: 3, spacing1: 30 }).feature!;
    const own = (k: number) => stepOf(ops, pattern).topology!.faces.filter((f) => f.role.includes(`${pattern}~${k}:`)).map((f) => f.role);
    expect(own(2)).toHaveLength(5);
    expect(own(3)).toHaveLength(5);
    // The floor of the third pocket, x from -30 to -10, and a post on it.
    const floor = at(ops, pattern, [[-20, 0, 6]])[0]!;
    expect(floor.role).toContain(`${pattern}~3:`);
    run(ops, "sketch.create", { plane: { face: floor } });
    run(ops, "sketch.circle.center", { center: [-20, 0], radius: 2 });
    run(ops, "sketch.finish", {});
    const post = run(ops, "solid.extrude", { distance: 8, name: "Post" }).feature!;
    const place = () => body(ops, "Post").measures.bbox.min;
    expect(place()[2]).toBeCloseTo(6, 6);
    amended(ops, pattern, { count1: 2 });
    expect(ops.getState().conflicts).toHaveLength(1);
    expect(stepOf(ops, post).status).not.toBe("ok");
    amended(ops, pattern, { count1: 4, spacing1: 25 });
    expect(ops.getState().conflicts).toEqual([]);
    expect(stepOf(ops, post).status).toBe("ok");
  });

  it("keeps faces and bodies apart when it is amended", () => {
    const { ops, faces } = withPocket();
    const pattern = run(ops, RECT, { faces, dir1: [-1, 0, 0], count1: 3, spacing1: 30 }).feature!;
    const swapped = ops.amend(pattern, { faces: null, bodies: ["Plate"] }, meta(ops, "bodies"));
    expect(swapped.ok ? "it landed" : JSON.stringify(swapped.error)).toContain("run solid.pattern.rectangular again and retract this one");
    // A face sent twice is one, as in the call.
    amended(ops, pattern, { faces: [faces[0]!, faces[0]!], count1: 2 });
    expect(volume(ops)).toBeCloseTo(144000 - 2 * 800, 3);
    expect(stepOf(ops, pattern).warning).toContain("also copied 4 more faces");
  });

  it("copies faces of a body in a moved component, from it or from outside, along the axes of where it was made", () => {
    for (const inside of [true, false]) {
      const ops = new PilotCadOps(kernel, solver);
      const part = run(ops, "component.create", { name: "Part" }).component!;
      run(ops, "solid.box", { length: 120, width: 120, height: 10, corner: [-60, -60, 0], name: "Plate" });
      const cut = run(ops, "solid.box", { length: 20, width: 10, height: 4, corner: [30, -5, 6], operation: "cut" }).feature!;
      const floor = at(ops, cut, [[40, 0, 6]]);
      run(ops, "occurrence.move", { occurrence: "Part:1", translate: [200, 0, 0], move_grounded: true });
      run(ops, "component.activate", { component: inside ? part : "root" });
      const pattern = run(ops, RECT, { faces: floor, dir1: [-1, 0, 0], count1: 3, spacing1: 40 }).feature!;
      expect(volume(ops), String(inside)).toBeCloseTo(144000 - 3 * 800, 3);
      // Turned by 90°, a pattern made in the part turns with it; one made in the root keeps the root's direction, so its
      // last copy falls off the plate (a_face_pattern_is_built_again_when_the_component_of_its_body_is_turned).
      run(ops, "component.activate", { component: "root" });
      run(ops, "occurrence.move", { occurrence: "Part:1", axis: [0, 0, 1], origin: [200, 0, 0], angle: "90 deg", move_grounded: true });
      expect(volume(ops), String(inside)).toBeCloseTo(144000 - (inside ? 3 : 2) * 800, 3);
      expect(faceCount(ops), String(inside)).toBe(inside ? 21 : 16);
      expect(stepOf(ops, pattern).status).toBe("ok");
    }
  });

  it("repeats a hole of an imported part, which has no features", () => {
    const source = plate();
    run(source, "solid.cylinder", { height: 10, radius: 3, base: [40, 0, 0], operation: "cut" });
    const step = must(source.file.exportStep({ name: "Bracket" })).data;
    const ops = new PilotCadOps(kernel, solver);
    const asset = must(ops.addAsset(new TextEncoder().encode(step))).asset;
    const part = run(ops, "file.insert_step", { path: asset }).feature!;
    const name = ops.getState().bodies[0]!.name;
    const wall = ops.getState().steps.flatMap((s) => (s.topology?.faces ?? []).map((f) => ({ s, f }))).find(({ f }) => Math.hypot(f.center[0] - 40, f.center[1]) < 1e-6 && Math.abs(f.center[2] - 5) < 1e-6)!;
    expect(part).toBeTruthy();
    const pattern = run(ops, RING, { faces: [{ step: wall.s.stepId, role: wall.f.role }], axis: "Z", count: 6 }).feature!;
    expect(volume(ops, name)).toBeCloseTo(144000 - 6 * 90 * Math.PI, 2);
    expect(faceCount(ops, name)).toBe(12);
    expect(stepOf(ops, pattern).topology!.faces.filter((f) => f.role.includes(`${pattern}~4:`))).toHaveLength(1);
    // Opened again with the file it was imported from.
    const again = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry), { assets: ops.assets });
    expect(volume(again, name)).toBeCloseTo(volume(ops, name), 6);
  });
});
