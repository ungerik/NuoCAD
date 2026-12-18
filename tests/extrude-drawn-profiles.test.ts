// An extrude's default profiles are what was drawn (upstream select_profiles' All and default_extrude_profiles, already so
// at 0d753a90), and a default join over a projected outline and its inward offset says how to pick the rim (upstream
// append_extrude_advice and has_projected_rim, 1dd68b6210 and 4ad76b754d, #32645, at b01cd951), called through
// PilotCadOps as an agent calls them. The volumes are upstream's
// a_default_join_explains_the_offset_inside_a_projected_outline and a_default_join_ignores_a_disjoint_projected_outline.

import { describe, expect, it } from "vitest";
import { PilotCadOps, PROJECTED_RIM_ADVICE } from "../src/ops/cadops.js";
import { kernel, meta, must, solver } from "./support.js";

const volumeOf = (ops: PilotCadOps, name: string) => ops.getState().bodies.find((b) => b.name === name)!.measures.volume_mm3 ?? NaN;
const close = (got: number, want: number) => expect(Math.abs(got - want)).toBeLessThanOrEqual(1e-6 * Math.max(1, Math.abs(want)));
const lifted = (z: number) => ({ origin: [0, 0, z], x_dir: [1, 0, 0], y_dir: [0, 1, 0] });
const sides = ["l1", "l2", "l3", "l4"];

/** Upstream's bracket: an 80 x 50 rectangle about the origin extruded 10 mm, and RimSketch 10 mm up holding that
 *  rectangle (projected from BaseSketch, or drawn again) and its offset 4 mm in. */
function bracket(project: boolean) {
  const ops = new PilotCadOps(kernel, solver);
  const rectangle = { center: [0, 0], corner: [40, 25] };
  must(ops.sketch.create({ plane: "XY", name: "BaseSketch" }, meta(ops, "the base")));
  must(ops.execute("sketch.rectangle.center", rectangle, meta(ops, "the bracket's outline")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  must(ops.solid.extrude({ distance: 10, name: "Bracket" }, meta(ops, "the bracket")));
  const sketch = must(ops.sketch.create({ plane: lifted(10) as never, name: "RimSketch" }, meta(ops, "on the bracket's top"))).feature;
  const outline = project
    ? must(ops.execute("sketch.project", { refs: sides.map((curve) => ({ sketch: "BaseSketch", curve })) }, meta(ops, "the outline, projected"))).created!.curves
    : (must(ops.execute("sketch.rectangle.center", rectangle, meta(ops, "the outline, drawn"))), sides); // its diagonals are construction
  must(ops.execute("sketch.offset", { curves: outline, distance: 4, side: [0, 0] }, meta(ops, "4 mm in")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  return { ops, sketch };
}

describe("an extrude's default profiles are the drawn ones", () => {
  // Value: protects=upstream's default join over a projected outline and its inward offset fills the centre (the drawn
  // offset is the only drawn profile) and its reply says how to pick the rim; a pick by a point between the loops joins
  // the rim and says nothing; the same outline drawn instead nests the offset as its hole (the rim) and says nothing;
  // fails_when=the default takes the projected outline (NuoCAD before 2026-12-18 built the rim), the advice is lost, or
  // it fires on a drawn outline or a pick; why_new=the owner's decision to follow upstream's default_extrude_profiles,
  // and the 1dd68b6210 port; seam=replay's selectProfiles, PilotCadOps's reply; no_claim=enclosed gaps (#19963).
  it("fills the centre of a projected rim, says how to pick the rim, and nests a drawn one (#32645)", () => {
    for (const [project, pickRim, expected] of [[true, false, 49_072], [true, true, 42_928], [false, false, 42_928]] as const) {
      const { ops, sketch } = bracket(project);
      const r = must(ops.solid.extrude({ sketch, distance: 3, operation: "join", ...(pickRim ? { profiles: [{ point: [38, 0] }] } : {}) } as never, meta(ops, "the rim")));
      close(volumeOf(ops, "Bracket"), expected);
      expect(r.warnings.includes(PROJECTED_RIM_ADVICE), `project=${project} pickRim=${pickRim}`).toBe(project && !pickRim);
      // Upstream 4ad76b754d: Edit Extrude to the default join says it again, and back to the picked rim says nothing.
      if (pickRim) {
        const centre = must(ops.amend(r.feature, { profiles: null }, meta(ops, "the default")));
        expect(centre.warnings).toContain(PROJECTED_RIM_ADVICE);
        close(volumeOf(ops, "Bracket"), 49_072);
        const rim = must(ops.amend(r.feature, { profiles: [{ point: [38, 0] }] }, meta(ops, "the rim again")));
        expect(rim.warnings).not.toContain(PROJECTED_RIM_ADVICE);
        close(volumeOf(ops, "Bracket"), 42_928);
      }
    }
  });

  // Value: protects=upstream a_default_join_ignores_a_disjoint_projected_outline: a pad drawn beside a projected outline
  // joins the pad alone and gives no advice; "all" means the drawn profiles too; the sketch view's `material` marks the
  // regions the default takes; fails_when=the projected outline is extruded by default or by "all", the advice fires
  // with no offset, or the view marks the projected rectangle; why_new=the default_extrude_profiles port; seam=replay's
  // selectProfiles, views.ts defaultMaterial.
  it("joins only what was drawn beside a projected outline, by default and with \"all\"", () => {
    for (const profiles of [undefined, "all"] as const) {
      const ops = new PilotCadOps(kernel, solver);
      must(ops.sketch.create({ plane: "XY", name: "Floor" }, meta(ops, "the floor")));
      must(ops.execute("sketch.rectangle.two_point", { p0: [-40, -25], p1: [40, 25] }, meta(ops, "the bracket's outline")));
      must(ops.sketch.finish({}, meta(ops, "done")));
      must(ops.solid.extrude({ distance: 10, name: "Bracket" }, meta(ops, "the bracket")));
      must(ops.sketch.create({ plane: "XY", name: "BaseSketch" }, meta(ops, "a rectangle to project")));
      must(ops.execute("sketch.rectangle.two_point", { p0: [-30, -10], p1: [-10, 10] }, meta(ops, "the rectangle")));
      must(ops.sketch.finish({}, meta(ops, "done")));
      const sketch = must(ops.sketch.create({ plane: lifted(10) as never, name: "Pad" }, meta(ops, "on the top"))).feature;
      must(ops.execute("sketch.project", { refs: sides.map((curve) => ({ sketch: "BaseSketch", curve })) }, meta(ops, "the rectangle, projected")));
      must(ops.execute("sketch.rectangle.two_point", { p0: [10, -10], p1: [30, 10] }, meta(ops, "the pad")));
      must(ops.sketch.finish({}, meta(ops, "done")));
      const pad = ops.sketches().find((k) => k.stepId === sketch)!;
      expect(pad.profiles.map((p) => [p.area, p.material]).sort()).toEqual([[400, false], [400, true]]);
      const r = must(ops.solid.extrude({ sketch, distance: 3, operation: "join", ...(profiles ? { profiles } : {}) } as never, meta(ops, "the pad")));
      expect(r.warnings).not.toContain(PROJECTED_RIM_ADVICE);
      close(volumeOf(ops, "Bracket"), 41_200);
    }
  });

  // Value: protects=a sketch of projected curves alone still extrudes them: the projection counts when nothing drawn
  // closes (upstream select_profiles' fallback); fails_when=the default refuses or builds nothing; why_new=the
  // default_extrude_profiles port.
  it("takes the projected outline when nothing drawn closes", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY", name: "BaseSketch" }, meta(ops, "the base")));
    must(ops.execute("sketch.rectangle.two_point", { p0: [0, 0], p1: [20, 10] }, meta(ops, "a rectangle")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const sketch = must(ops.sketch.create({ plane: lifted(5) as never, name: "Copy" }, meta(ops, "above it"))).feature;
    must(ops.execute("sketch.project", { refs: sides.map((curve) => ({ sketch: "BaseSketch", curve })) }, meta(ops, "the rectangle, projected")));
    must(ops.execute("sketch.line", { points: [[30, 0], [40, 0]] }, meta(ops, "a line that closes nothing")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ sketch, distance: 2, name: "Block" } as never, meta(ops, "the projection")));
    close(volumeOf(ops, "Block"), 400);
    expect(ops.sketches().at(-1)!.profiles.every((p) => p.material)).toBe(true);
  });
});
