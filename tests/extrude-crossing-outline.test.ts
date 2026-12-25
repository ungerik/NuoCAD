// An extrude of every profile says when an outline of its sketch crosses itself (upstream crossing_loops and
// crossing_loop_notes, f29a1ae335, #29849, at b01cd951), called through PilotCadOps as an agent calls them. The cases are
// upstream's an_extrude_of_every_profile_says_when_its_loop_comes_to_cross_itself and
// an_extrude_of_every_profile_is_quiet_about_a_loop_that_only_touches_itself (crates/engine/tests/unit/profile_curves_tests.rs).

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import { crossingLoops } from "../src/sketch/profiles.js";
import { kernel, meta, must, solver } from "./support.js";

const CROSSING = "the outline of `Profile` crosses itself (`l1` and `l4` cross), so it bounds 2 regions and `Extrude1` extrudes each of them";

/** Upstream's notched block: a 40 × 30 block with a 20 × 20 notch, its sides dimensioned, the notch wall l4 20 mm,
 *  extruded 10 mm with every profile. */
function notchedBlock(profiles?: unknown) {
  const ops = new PilotCadOps(kernel, solver);
  const sketch = must(ops.sketch.create({ plane: "XY", name: "Profile" }, meta(ops, "the profile"))).feature;
  must(ops.execute("sketch.line", { points: [[0, 0], [40, 0], [40, 30], [20, 30], [20, 10], [0, 10]], closed: true, infer: true }, meta(ops, "the notched outline")));
  for (const [line, value] of [["l1", 40], ["l2", 30], ["l3", 20]] as const) must(ops.execute("sketch.dimension", { entities: [line], value }, meta(ops, `${line} is ${value}`)));
  const wall = must(ops.execute("sketch.dimension", { entities: ["l4"], value: 20 }, meta(ops, "the notch wall"))).feature;
  must(ops.sketch.finish({}, meta(ops, "done")));
  const block = must(ops.solid.extrude({ sketch, distance: 10, name: "Block", ...(profiles ? { profiles } : {}) } as never, meta(ops, "the block")));
  return { ops, wall, block };
}

const stepWarning = (ops: PilotCadOps, step: string) => ops.getState().steps.find((s) => s.stepId === step)?.warning;

describe("an extrude of every profile and an outline that crosses itself", () => {
  // Value: protects=upstream: a dimension that runs the notch wall past the bottom line makes the one loop cross itself,
  // so it bounds two regions; the extrude of every profile (the default, and "all") still takes both and now says why,
  // naming the sketch, the crossing curves and the feature, and says nothing again once the loop is simple; a pick says
  // nothing; fails_when=the note is lost, fires on a simple loop or a pick, or names the wrong curves;
  // why_new=the f29a1ae335 port; seam=replay's solid.extrude warning; no_claim=how many bodies the regions make.
  it("says when its loop comes to cross itself, and goes quiet when it no longer does", () => {
    for (const profiles of [undefined, "all"]) {
      const { ops, wall, block } = notchedBlock(profiles);
      expect(stepWarning(ops, block.feature), String(profiles)).toBeUndefined();
      must(ops.amend(wall, { value: 35 }, meta(ops, "the wall past the bottom")));
      expect(stepWarning(ops, block.feature)).toBe(CROSSING);
      must(ops.amend(wall, { value: 20 }, meta(ops, "back")));
      expect(stepWarning(ops, block.feature)).toBeUndefined();
    }
    // A pick of one region names what it takes: nothing to say.
    const picked = notchedBlock([{ point: [30, 5] }]);
    must(picked.ops.amend(picked.wall, { value: 35 }, meta(picked.ops, "the wall past the bottom")));
    expect(stepWarning(picked.ops, picked.block.feature)).toBeUndefined();
  });

  // Upstream a_parameter_change_that_makes_a_loop_cross_itself_says_so_in_its_reply, …_that_changes_a_warning_…,
  // …_that_leaves_the_warnings_as_they_were_lists_none and …_that_ends_a_warning_lists_it_as_null (#34103), its `warnings`
  // under the name step_warnings.
  it("is listed in the reply of the parameter change that brings or ends it", () => {
    for (const many of [false, true]) {
      const { ops, wall, block } = notchedBlock();
      must(ops.execute("parameters.add", { name: "D", expression: "20 mm" }, meta(ops, "the notch wall")));
      must(ops.amend(wall, { value: "D" } as never, meta(ops, "the wall follows D")));
      const change = (expression: string) => must(ops.execute("parameters.change", many ? { changes: { D: expression } } : { name: "D", expression }, meta(ops, `D is ${expression}`)));
      expect(change("25 mm").step_warnings).toBeUndefined();
      const crossed = change("35 mm");
      expect(crossed).toMatchObject({ errors: [], step_warnings: [{ feature: block.feature, warning: CROSSING }] });
      expect(change("40 mm").step_warnings).toBeUndefined();
      expect(change("20 mm").step_warnings).toEqual([{ feature: block.feature, warning: null }]);
    }
  });

  // Value: protects=the note's two NuoCAD-side rules: the default (no profiles) says it only when nothing nests (upstream
  // stores All then; with a hole drawn the default is the nested rule and the note stays quiet, while "all" still says
  // it), and it names the sketch and the extrude as the timeline calls them now (an unnamed sketch Sketch<n>, the extrude
  // numbered among the extrudes still in the design, a retracted one not counted); fails_when=the default with a hole
  // says it, an unnamed sketch is named by its step id or off by one, or a retracted extrude shifts the number;
  // why_new=the cases above name their sketch, extrude once and draw nothing nested, so replay.ts's nested condition,
  // sketchNameOf's fallback and extrudeNameOf's retracted filter never ran; seam=none; no_claim=upstream's wording for
  // a nested selection (it has no note for one).
  it("stays quiet for the default when a hole nests, and names an unnamed sketch and a renumbered extrude", () => {
    const crossing = (profiles?: unknown) => {
      const ops = new PilotCadOps(kernel, solver);
      const sketch = must(ops.sketch.create({ plane: "XY" }, meta(ops, "an unnamed sketch"))).feature;
      must(ops.execute("sketch.line", { points: [[0, 0], [40, 0], [40, 30], [20, 30], [20, 10], [0, 10]], closed: true, infer: true }, meta(ops, "the notched outline")));
      for (const [line, value] of [["l1", 40], ["l2", 30], ["l3", 20]] as const) must(ops.execute("sketch.dimension", { entities: [line], value }, meta(ops, `${line} is ${value}`)));
      const wall = must(ops.execute("sketch.dimension", { entities: ["l4"], value: 20 }, meta(ops, "the notch wall"))).feature;
      must(ops.sketch.circleCenter({ center: [30, 20], radius: 2 }, meta(ops, "a hole in the block")));
      must(ops.sketch.finish({}, meta(ops, "done")));
      // An extrude taken back before the block's: the block is still the design's first extrude.
      const gone = must(ops.solid.extrude({ sketch, distance: 3, name: "Gone" } as never, meta(ops, "a trial")));
      must(ops.retract(gone.feature, meta(ops, "not this one")));
      const block = must(ops.solid.extrude({ sketch, distance: 10, name: "Block", ...(profiles ? { profiles } : {}) } as never, meta(ops, "the block")));
      must(ops.amend(wall, { value: 35 }, meta(ops, "the wall past the bottom")));
      return stepWarning(ops, block.feature);
    };
    expect(crossing()).toBeUndefined();
    expect(crossing("all")).toBe("the outline of `Sketch1` crosses itself (`l1` and `l4` cross), so it bounds 2 regions and `Extrude1` extrudes each of them");
  });

  // Value: protects=upstream: a loop that only touches itself (a corner on another side, a bow tie whose middle corners
  // meet at one point) says nothing, though it bounds two regions; fails_when=a touch is read as a crossing;
  // why_new=the f29a1ae335 port.
  it("is quiet about a loop that only touches itself", () => {
    const cornerOnASide = [[0, 0], [40, 0], [40, 20], [20, 0], [0, 20]];
    const bowTie = [[0, 0], [20, 10], [40, 0], [40, 20], [20, 10], [0, 20]];
    for (const points of [cornerOnASide, bowTie]) {
      const ops = new PilotCadOps(kernel, solver);
      const sketch = must(ops.sketch.create({ plane: "XY", name: "Touching" }, meta(ops, "a sketch"))).feature;
      must(ops.execute("sketch.line", { points, closed: true, infer: false }, meta(ops, "a loop that touches itself")));
      must(ops.sketch.finish({}, meta(ops, "done")));
      const r = must(ops.solid.extrude({ sketch, distance: 5, name: "Pieces" } as never, meta(ops, "the pieces")));
      expect(r.evaluation.status, JSON.stringify(points)).toBe("ok");
      expect(stepWarning(ops, r.feature), JSON.stringify(points)).toBeUndefined();
    }
  });

  // Value: protects=crossingLoops' rules: a loop closed through a Coincident counts, an arc crossing a line counts, a
  // tangent arc and an open chain do not, construction curves are left out; fails_when=any of these is misread;
  // why_new=the f29a1ae335 port (crossing_loops).
  it("finds crossing loops of lines and arcs as upstream does", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    // A bow tie whose crossing is in the middle of two sides: l1 and l3 cross.
    must(ops.execute("sketch.line", { points: [[0, 0], [20, 20], [20, 0], [0, 20]], closed: true, infer: false }, meta(ops, "a crossed bow tie")));
    const model = () => ops.sketches().at(-1)!;
    const loops = (m: ReturnType<typeof model>) => crossingLoops({ points: m.points.map((p) => ({ ...p, pos: [...p.pos] as [number, number] })), curves: structuredClone(m.curves) as never, constraints: structuredClone(m.constraints) as never, counters: {} });
    expect(loops(model())).toEqual([{ curves: ["l1", "l2", "l3", "l4"], crossings: [["l1", "l3"]] }]);
    // An open chain crossing itself is no loop.
    must(ops.execute("sketch.line", { points: [[50, 0], [70, 20], [70, 0], [50, 20]], infer: false, connect: false }, meta(ops, "an open zigzag")));
    expect(loops(model()).map((l) => l.curves)).toEqual([["l1", "l2", "l3", "l4"]]);
  });
});
