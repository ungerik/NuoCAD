// A sketch's curves as the viewport draws them (src/ui/viewport/scene.tsx sketchMaterials, sketchLines): through the
// bodies, and a selected one in a rim.

import { describe, expect, it } from "vitest";
import { sketchLines, sketchMaterials, type SketchCurveLines } from "../src/ui/viewport/scene.js";
import { FIXED, THEMES } from "../src/ui/theme.js";
import { cssColor } from "../src/ui/viewport/lines.js";

const curves: SketchCurveLines[] = [
  { id: "l1", look: "free", segments: [0, 0, 0, 10, 0, 0] },
  { id: "l2", look: "fixed", segments: [10, 0, 0, 10, 10, 0] },
  { id: "l3", look: "construction", segments: [10, 10, 0, 0, 0, 0] },
];
const hex = (css: string) => cssColor(css).color.getHexString();
/** Each line object's colour, width and number of segments, in drawing order. */
const drawn = (active: boolean, selected: readonly string[]) =>
  sketchLines(curves, sketchMaterials(THEMES.light), active, { hover: null, selected: new Set(selected) })
    .sort((a, b) => a.renderOrder - b.renderOrder)
    .map((l) => ({ colour: l.material.color.getHexString(), width: l.material.linewidth, segments: l.geometry.instanceCount, order: l.renderOrder, tested: l.material.depthTest }));

describe("a sketch's lines", () => {
  // Value: protects=upstream #32067 (viewport.rs selected_active_sketch_curves_draw_all_rims_before_cores: two selected
  // curves draw rim, rim, core, core, the rim 3 px wider than the 3.5 px core); fails_when=a selected curve has no rim,
  // or a neighbour's rim is drawn over a core and leaves a gap where they meet; why_new=solidcraft port at 0b976da3;
  // seam=sketchLines' objects and their order.
  it("give the selected curves a rim, every rim before any core", () => {
    const lines = drawn(true, ["l1", "l2"]);
    expect(lines.map((l) => [l.colour, l.width, l.segments])).toEqual([
      [hex(THEMES.light.sketch_construction), 1.2, 1],
      [hex(FIXED.sel_edge_rim), 6.5, 2],
      [hex(FIXED.sel_edge), 3.5, 2],
    ]);
  });

  // Value: protects=upstream #34800 (viewport.rs a_shown_finished_sketch_is_drawn_through_bodies_whatever_the_preference):
  // the open sketch and a finished one are both drawn through the bodies; fails_when=a finished sketch's curve goes
  // behind a body, or is drawn before the bodies' own faces and edges (order 0 to 1.5) and so painted over;
  // why_new=solidcraft port at 0b976da3; seam=the line materials and orders.
  it("are drawn through the bodies, the open sketch's and a finished one's", () => {
    for (const active of [true, false]) {
      const lines = drawn(active, ["l2"]);
      expect(lines).toHaveLength(4);
      expect(lines.every((l) => !l.tested && l.order > 1.5), `active ${active}`).toBe(true);
    }
    // A lit edge (EdgeHighlight, from 2) lies over a finished sketch's curves on it.
    expect(drawn(false, ["l2"]).every((l) => l.order < 2)).toBe(true);
  });
});
