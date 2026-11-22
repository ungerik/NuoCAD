// The sketch's own axes, `x` and `y`, as constraint and dimension targets, called through PilotCadOps as an agent would.
// Expectations are upstream's tests at solidcraft 578451de9388ba33580966cf0a486fdaa17e9eee
// (crates/engine/src/cmd/sketch_axis_ref_tests.rs, and sketch_modify_tests.rs
// mirror_origin_axes_keep_symmetry_and_fully_constrained_sources_driving_copies): an axis becomes one linked
// construction line on it, shared by every constraint on that axis, reported in `created` and left out of profiles.
// NuoCAD mints every curve and point id (l1, p3…), so upstream's cases of a curve or point called `x` or `y` have no
// counterpart here.

import { describe, expect, it } from "vitest";
import { PilotCadOps, type SketchView } from "../src/ops/cadops.js";
import { expectClose, kernel, meta, must, refused, solver } from "./support.js";

function open(plane: unknown = "XY"): PilotCadOps {
  const ops = new PilotCadOps(kernel, solver);
  must(ops.sketch.create({ plane }, meta(ops, "a sketch")));
  return ops;
}

const view = (ops: PilotCadOps): SketchView => ops.sketches().at(-1)!;

/** A point's position: a point id or `<curve>.start|end|center`. */
function pt(ops: PilotCadOps, ref: string): [number, number] {
  const v = view(ops);
  const [cid, role] = ref.split(".");
  const c = role ? (v.curves.find((x) => x.id === cid) as unknown as Record<string, string> | undefined) : undefined;
  const id = c ? c[role === "center" ? "center" : role!]! : ref;
  const p = v.points.find((q) => q.id === id);
  if (!p) throw new Error(`no point ${ref}`);
  return [p.pos[0], p.pos[1]];
}

/** The sketch's axis lines, as [axis, curve id], from the links its steps recorded. */
function axisLines(ops: PilotCadOps): [string, string][] {
  const axisOf = new Map<string, string>();
  for (const { entry } of ops.entries()) {
    const links = (entry as { decided?: { sketch?: { links?: { id: string; source: { sketch_axis?: string } }[] } } }).decided?.sketch?.links ?? [];
    for (const l of links) if (l.source.sketch_axis) axisOf.set(l.id, l.source.sketch_axis);
  }
  return view(ops).curves.flatMap((c) => (c.link !== undefined && axisOf.has(c.link) ? [[axisOf.get(c.link)!, c.id] as [string, string]] : []));
}

/** Line `id` is a fixed, linked construction line through the sketch origin along `dir`. */
function expectAxisLine(ops: PilotCadOps, id: string, dir: [number, number]) {
  const v = view(ops);
  const c = v.curves.find((x) => x.id === id)!;
  expect(c.type).toBe("line");
  expect(c.construction).toBe(true);
  expect(c.link).toBeDefined();
  if (c.type !== "line") return;
  for (const p of [c.start, c.end].map((q) => v.points.find((x) => x.id === q)!)) {
    expect(p.fixed).toBe(true);
    expectClose(p.pos[0] * dir[1] - p.pos[1] * dir[0], 0, 1e-9);
  }
}

const line = (ops: PilotCadOps, points: [number, number][], intent = "a line") => must(ops.sketch.line({ points, connect: false }, meta(ops, intent))).created!.curves[0]!;

describe("the sketch axes x and y as constraint targets (sketch_axis_ref_tests.rs)", () => {
  // Value: protects=Symmetry about `y` mirrors the pick across the sketch's y axis through one linked construction line,
  // reported in created and reused by the next constraint on y (issue_394_symmetry_about_the_sketch_y_axis);
  // fails_when=x/y are refused, a second line is made, or the first pick moves; why_new=the axes waited for the link
  // model (#27); seam=sketchops curveOrAxisRef → link.ts sketchAxisLine; no_claim=the UI's axis picks.
  it("puts two ends symmetric about the y axis, sharing one axis line", () => {
    const ops = open();
    const a = line(ops, [[-4, 0], [10, 0]]);
    const r = must(ops.sketch.constraintSymmetry({ a: `${a}.start`, b: `${a}.end`, line: "y" }, meta(ops, "symmetric about y")));
    const [s, e] = [pt(ops, `${a}.start`), pt(ops, `${a}.end`)];
    expectClose(s[0] + e[0], 0, 1e-7);
    expectClose(s[1] - e[1], 0, 1e-7);
    expectClose(s[0], -4, 1e-7); // the first entity stays
    const axes = axisLines(ops);
    expect(axes).toHaveLength(1);
    expect(axes[0]![0]).toBe("y");
    expectAxisLine(ops, axes[0]![1], [0, 1]);
    expect(r.created!.curves).toEqual([axes[0]![1]]);
    expect(r.created!.constraints).toHaveLength(1);

    const b = line(ops, [[-3, 5], [8, 5]]);
    const r2 = must(ops.sketch.constraintSymmetry({ a: `${b}.start`, b: `${b}.end`, line: "y" }, meta(ops, "again about y")));
    expect(r2.created!.curves).toEqual([]);
    expect(axisLines(ops)).toHaveLength(1);
  });

  // Value: protects=a rectangle made symmetric about both axes is centred on the origin and the axis lines, being
  // construction, leave it one profile that extrudes (a_rectangle_centred_on_the_origin_keeps_one_profile);
  // fails_when=the axis lines split the profile or are not construction; why_new=port; seam=profiles skip construction
  // curves; no_claim=none.
  it("centres a rectangle on the origin and keeps it one profile", () => {
    const ops = open();
    const r = must(ops.sketch.rectangleTwoPoint({ p0: [2, 1], p1: [12, 7] }, meta(ops, "a rectangle")));
    const lines = r.created!.curves;
    const dir = (id: string) => {
      const c = view(ops).curves.find((x) => x.id === id) as { start: string; end: string };
      const [a, b] = [pt(ops, c.start), pt(ops, c.end)];
      return [b[0] - a[0], b[1] - a[1]];
    };
    const horizontal = lines.find((l) => Math.abs(dir(l)[1]!) < 1e-9)!;
    const vertical = lines.find((l) => Math.abs(dir(l)[0]!) < 1e-9)!;
    must(ops.sketch.constraintSymmetry({ a: `${horizontal}.start`, b: `${horizontal}.end`, line: "y" }, meta(ops, "about y")));
    must(ops.sketch.constraintSymmetry({ a: `${vertical}.start`, b: `${vertical}.end`, line: "x" }, meta(ops, "about x")));
    const ends = lines.flatMap((l) => [pt(ops, `${l}.start`), pt(ops, `${l}.end`)]);
    const lo = [Math.min(...ends.map((p) => p[0])), Math.min(...ends.map((p) => p[1]))];
    const hi = [Math.max(...ends.map((p) => p[0])), Math.max(...ends.map((p) => p[1]))];
    expectClose(lo[0]! + hi[0]!, 0, 1e-7);
    expectClose(lo[1]! + hi[1]!, 0, 1e-7);
    expect(axisLines(ops)).toHaveLength(2);
    expect(view(ops).profiles).toHaveLength(1);
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 5 }, meta(ops, "extrude it")));
    expect(ops.displayBodies()).toHaveLength(1);
  });

  // Value: protects=the axes are the plane's own, whatever plane: on a plane along world Y and Z away from the world
  // origin, symmetry about x mirrors across the sketch's x, and the axis line lies on the plane's x axis in world space
  // (sketch_axes_on_a_plane_off_the_world_axes); fails_when=the axis is read as a world axis; why_new=port;
  // seam=sketchAxisGeom in sketch coordinates; no_claim=none.
  it("takes the plane's own axes on a plane off the world axes", () => {
    const ops = open({ origin: [5, 7, 9], x_dir: [0, 1, 0], y_dir: [0, 0, 1] });
    const a = line(ops, [[3, -6], [3, 2]]);
    must(ops.sketch.constraintSymmetry({ a: `${a}.start`, b: `${a}.end`, line: "x" }, meta(ops, "about x")));
    const [s, e] = [pt(ops, `${a}.start`), pt(ops, `${a}.end`)];
    expectClose(s[1] + e[1], 0, 1e-7);
    expectClose(s[0] - e[0], 0, 1e-7);
    const axes = axisLines(ops);
    expect(axes).toHaveLength(1);
    expectAxisLine(ops, axes[0]![1], [1, 0]);
    const f = view(ops).frame;
    const c = view(ops).curves.find((x) => x.id === axes[0]![1]) as { start: string; end: string };
    for (const q of [c.start, c.end]) {
      const [u, v] = pt(ops, q);
      const w = [0, 1, 2].map((i) => f.origin[i]! + u * f.xDir[i]! + v * f.yDir[i]! - [5, 7, 9][i]!);
      expectClose(w[0]!, 0, 1e-9); // on the plane's x axis: world Y through its origin
      expectClose(w[2]!, 0, 1e-9);
    }
  });

  // Value: protects=Parallel, Perpendicular, Collinear, Tangent and Coincident (either pick order) take x and y, with
  // still one line per axis (other_line_constraints_take_sketch_axes, on XZ); fails_when=any of them refuses an axis or
  // makes a second line; why_new=port; seam=curveOrAxisRef, coincident's axis fallback; no_claim=none.
  it("lets the other line constraints take the axes", () => {
    const ops = open("XZ");
    const p = line(ops, [[1, 1], [6, 3]]);
    must(ops.sketch.constraintParallel({ a: p, b: "x" }, meta(ops, "parallel to x")));
    expectClose(pt(ops, `${p}.start`)[1] - pt(ops, `${p}.end`)[1], 0, 1e-7);
    const q = line(ops, [[-2, 1], [-1, 6]]);
    must(ops.sketch.constraintPerpendicular({ a: "x", b: q }, meta(ops, "perpendicular to x")));
    expectClose(pt(ops, `${q}.start`)[0] - pt(ops, `${q}.end`)[0], 0, 1e-7);
    const r = line(ops, [[2, -5], [4, -8]]);
    must(ops.sketch.constraintCollinear({ a: r, b: "y" }, meta(ops, "on the y axis")));
    expectClose(pt(ops, `${r}.start`)[0], 0, 1e-7);
    expectClose(pt(ops, `${r}.end`)[0], 0, 1e-7);
    const c = must(ops.sketch.circleCenter({ center: [10, 4], radius: 2 }, meta(ops, "a circle"))).created!.curves[0]!;
    must(ops.sketch.constraintTangent({ a: c, b: "x" }, meta(ops, "tangent to x")));
    const rc = (view(ops).curves.find((k) => k.id === c) as { r: number }).r;
    expectClose(Math.abs(pt(ops, `${c}.center`)[1]), rc, 1e-7);
    const u = must(ops.sketch.point({ point: [7, 9], connect: false }, meta(ops, "point u"))).created!.points[0]!;
    must(ops.sketch.constraintCoincident({ a: u, b: "x" }, meta(ops, "u on x")));
    expectClose(pt(ops, u)[1], 0, 1e-7);
    const v = must(ops.sketch.point({ point: [7, 9], connect: false }, meta(ops, "point v"))).created!.points[0]!;
    must(ops.sketch.constraintCoincident({ a: "y", b: v }, meta(ops, "v on y")));
    expectClose(pt(ops, v)[0], 0, 1e-7);
    expect(axisLines(ops).map(([n]) => n).sort()).toEqual(["x", "y"]);
  });

  // Value: protects=Tangent with `x` takes the axis in either pick order, not a curve's end (upstream
  // a_point_named_like_an_axis_leaves_tangent_on_the_axis: x and y name the axes before their lines exist);
  // fails_when=tangentEnd reads x as a point; why_new=port; seam=tangentEnd; no_claim=none.
  it("makes a circle tangent to the x axis either pick order", () => {
    for (const [first, second] of [["c", "x"], ["x", "c"]] as const) {
      const ops = open();
      const c = must(ops.sketch.circleCenter({ center: [10, 4], radius: 2 }, meta(ops, "a circle"))).created!.curves[0]!;
      must(ops.sketch.constraintTangent({ a: first === "c" ? c : "x", b: second === "c" ? c : "x" }, meta(ops, "tangent to x")));
      expect(axisLines(ops).map(([n]) => n)).toEqual(["x"]);
      expectClose(Math.abs(pt(ops, `${c}.center`)[1]), 2, 1e-7);
    }
  });

  // Value: protects=Mirror about x or y copies across the sketch's axis through its linked construction line, held by
  // two Symmetric constraints (mirror_origin_axes_keep_symmetry_and_fully_constrained_sources_driving_copies, without
  // its parameters); fails_when=x/y are refused as mirror lines; why_new=port (afe7dcd4e); seam=sketch.mirror;
  // no_claim=origin axes {axis} as mirror lines.
  it("mirrors about the sketch axes", () => {
    for (const axis of ["x", "y"] as const) {
      const ops = open();
      const source = line(ops, [[10, 3], [15, 8]]);
      const out = must(ops.sketch.mirror({ entities: [source], line: axis }, meta(ops, `mirror about ${axis}`)));
      const [l] = axisLines(ops).map(([, id]) => id);
      expectAxisLine(ops, l!, axis === "x" ? [1, 0] : [0, 1]);
      expect(view(ops).constraints.filter((k) => k.kind.kind === "symmetric" && k.kind.curve === l)).toHaveLength(2);
      const copy = out.created!.curves.find((id) => id !== l)!;
      // Each end of the source has its mirror image at an end of the copy.
      const ends = [pt(ops, `${copy}.start`), pt(ops, `${copy}.end`)];
      for (const se of ["start", "end"]) {
        const s = pt(ops, `${source}.${se}`);
        const expected = axis === "y" ? [-s[0], s[1]] : [s[0], -s[1]];
        expect(Math.min(...ends.map((g) => Math.hypot(g[0] - expected[0]!, g[1] - expected[1]!)))).toBeLessThan(1e-6);
      }
    }
  });

  // Value: protects=the axis line and what holds to it come back from the log (the_axis_survives_save_and_load), and an
  // amend of an earlier step replays the axis constraint as recorded; fails_when=applyDecision asks for a reference the
  // step never read; why_new=port; seam=sketchops applyDecision sketchAxisOf; no_claim=none.
  it("replays the axis line from the log", () => {
    const ops = open("YZ");
    const a = line(ops, [[-4, 0], [10, 0]]);
    must(ops.sketch.constraintSymmetry({ a: `${a}.start`, b: `${a}.end`, line: "y" }, meta(ops, "about y")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const fresh = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry));
    const v = fresh.sketches().at(-1)!;
    expect(v.curves.filter((c) => c.link !== undefined)).toHaveLength(1);
    expect(v.report.status).toBe("ok");
    const s = v.points.find((p) => p.id === (v.curves.find((c) => c.id === a) as { start: string }).start)!.pos;
    const e = v.points.find((p) => p.id === (v.curves.find((c) => c.id === a) as { end: string }).end)!.pos;
    expectClose(s[0] + e[0], 0, 1e-7);
  });

  // Value: protects=hostile line references are refused and change nothing, and the constraints that take no axis still
  // refuse x/y (bad_line_references_are_errors_and_change_nothing); fails_when=a refusal lands a step or leaves an axis
  // line; why_new=port; seam=paramsError, curveOrAxisRef; no_claim=a redundant Parallel (NuoCAD keeps redundant
  // constraints; upstream's if_redundant on constraints is not ported).
  it("refuses bad line references and leaves the sketch as it was", () => {
    const ops = open();
    const a = line(ops, [[-4, 0], [10, 0]]);
    const b = line(ops, [[0, 3], [9, 4]], "line b");
    const entries = ops.entries().length;
    const hostile: unknown[] = ["Y", "X", "z", "", "x.start", " y", 5, null, ["y"], { axis: "y" }];
    for (const v of hostile) {
      expect(ops.sketch.constraintSymmetry({ a: `${a}.start`, b: `${a}.end`, line: v as string }, meta(ops, "bad")).ok).toBe(false);
      for (const run of [ops.sketch.constraintParallel, ops.sketch.constraintPerpendicular, ops.sketch.constraintCollinear, ops.sketch.constraintTangent]) {
        expect(run({ a: b, b: v as string }, meta(ops, "bad")).ok).toBe(false);
      }
      expect(ops.sketch.constraintCoincident({ a: `${b}.start`, b: v as string }, meta(ops, "bad")).ok).toBe(false);
    }
    // Constraints that take no axis refuse x / y.
    refused(ops.sketch.constraintEqual({ a: b, b: "x" }, meta(ops, "equal to x")), "BadParams");
    refused(ops.sketch.constraintConcentric({ a: b, b: "x" }, meta(ops, "concentric with x")), "BadParams");
    refused(ops.sketch.constraintMidpoint({ point: `${b}.start`, line: "y" }, meta(ops, "midpoint of y")), "BadParams");
    refused(ops.sketch.constraintHorizontalVertical({ line: "x" }, meta(ops, "x horizontal")), "BadParams");
    expect(ops.entries()).toHaveLength(entries);
    expect(axisLines(ops)).toEqual([]);
    expect(view(ops).curves.some((c) => c.link !== undefined)).toBe(false);
  });
});

describe("the sketch axes x and y as dimension targets (sketch_axis_ref_tests.rs)", () => {
  // Value: protects=a dimension takes x/y: a line parallel to an axis gets its distance to it, a point its distance to
  // the other, and both share one line per axis (issue_2364_dimension_to_a_sketch_axis); fails_when=x/y are unknown
  // entities or a second line is made; why_new=port (1939adba6); seam=dimension's ent → sketchAxisLine; no_claim=none.
  it("dimensions a line and a point to the axes (issue #2364)", () => {
    const ops = open();
    const a = line(ops, [[5, 0], [5, 10]]);
    must(ops.sketch.constraintHorizontalVertical({ line: a }, meta(ops, "vertical")));
    must(ops.sketch.dimension({ entities: [a, "y"], value: 12 }, meta(ops, "12 from y")));
    for (const end of ["start", "end"]) expectClose(Math.abs(pt(ops, `${a}.${end}`)[0]), 12, 1e-7);
    const axes = axisLines(ops);
    expect(axes.map(([n]) => n)).toEqual(["y"]);
    expectAxisLine(ops, axes[0]![1], [0, 1]);
    must(ops.sketch.dimension({ entities: [`${a}.end`, "x"], value: 7 }, meta(ops, "7 from x")));
    must(ops.sketch.dimension({ entities: ["y", `${a}.start`], driven: true }, meta(ops, "a reference to y")));
    expectClose(Math.abs(pt(ops, `${a}.end`)[1]), 7, 1e-7);
    expect(axisLines(ops).map(([n]) => n).sort()).toEqual(["x", "y"]);
  });

  // Value: protects=a circle's centre dimensioned to y then x lands 40 from y and 15 from x, the circle keeping its radius
  // (issue_3137_dimensions_from_a_circle_centre_to_the_sketch_axes); fails_when=the centre does not move or the radius
  // is taken; why_new=port; seam=dimension point-to-line; no_claim=none.
  it("dimensions a circle's centre to both axes (issue #3137)", () => {
    const ops = open();
    const c = must(ops.sketch.circleCenter({ center: [30, 20], radius: 5 }, meta(ops, "a circle"))).created!.curves[0]!;
    const r = must(ops.sketch.dimension({ entities: [`${c}.center`, "y"], value: 40 }, meta(ops, "40 from y")));
    expect(r.created!.curves).toHaveLength(1);
    must(ops.sketch.dimension({ entities: [`${c}.center`, "x"], value: 15 }, meta(ops, "15 from x")));
    const o = pt(ops, `${c}.center`);
    expectClose(o[0], 40, 1e-7);
    expectClose(o[1], 15, 1e-7);
    expect(axisLines(ops)).toHaveLength(2);
    expectAxisLine(ops, r.created!.curves[0]!, [0, 1]);
    expectClose((view(ops).curves.find((k) => k.id === c) as { r: number }).r, 5, 1e-7);
  });

  // Value: protects=a free line dimensioned to an axis, either pick order, is the distance to it (not its length) and is
  // kept parallel to it, so all of it holds the distance (dimension_measures_a_line_to_an_origin_axis, with the sketch
  // axis); fails_when=the line's start is measured with the line free to turn, or the line's length is set;
  // why_new=port (b41c817b1); seam=dimension's parallel branch, keepParallel; no_claim=the reported measured value
  // (NuoCAD's dimension reply carries none).
  it("keeps a free line parallel to the axis it is dimensioned to, either pick order", () => {
    for (const order of ["line first", "axis first"]) {
      const ops = open();
      const l = line(ops, [[-4, 7], [10, 7]]);
      must(ops.sketch.dimension({ entities: order === "line first" ? [l, "x"] : ["x", l], value: 12 }, meta(ops, "12 from x")));
      expectClose(Math.abs(pt(ops, `${l}.start`)[1]), 12, 1e-7);
      expectClose(pt(ops, `${l}.end`)[1] - pt(ops, `${l}.start`)[1], 0, 1e-7);
      const [s, e] = [pt(ops, `${l}.start`), pt(ops, `${l}.end`)];
      expect(Math.abs(Math.hypot(e[0] - s[0], e[1] - s[1]) - 12)).toBeGreaterThan(1);
      expect(view(ops).constraints.filter((k) => k.kind.kind === "parallel")).toHaveLength(1);
    }
  });

  // Value: protects=the Parallel to the axis is added when the line is parallel only to another free line, and left out
  // once that line's direction is fixed (a_line_parallel_to_a_free_line_still_keeps_parallel_to_the_axis) or the line
  // has an angle (a_line_with_an_angle_gets_no_parallel_to_the_axis); fails_when=directionFixed counts a free chain or
  // misses a fixed one; why_new=port; seam=directionFixed; no_claim=none.
  it("adds the Parallel only when nothing sets the line's direction", () => {
    for (const fixed of [false, true]) {
      const ops = open();
      const l = line(ops, [[-4, 7], [10, 7]]);
      const m = line(ops, [[-4, 20], [10, 20]], "line m");
      must(ops.sketch.constraintParallel({ a: l, b: m }, meta(ops, "l parallel to m")));
      if (fixed) must(ops.sketch.constraintHorizontalVertical({ line: m, mode: "horizontal" }, meta(ops, "m horizontal")));
      must(ops.sketch.dimension({ entities: [l, "x"], value: 12 }, meta(ops, "12 from x")));
      const [axis] = axisLines(ops).map(([, id]) => id);
      const toAxis = view(ops).constraints.filter((k) => k.kind.kind === "parallel" && (k.kind.a === axis || k.kind.b === axis));
      expect(toAxis).toHaveLength(fixed ? 0 : 1);
      expectClose(Math.abs(pt(ops, `${l}.start`)[1]), 12, 1e-7);
      expectClose(Math.abs(pt(ops, `${l}.end`)[1]), 12, 1e-7);
    }
    const ops = open();
    const l = line(ops, [[-4, 7], [10, 7]]);
    must(ops.sketch.dimension({ entities: [l], type: "angle", value: 0 }, meta(ops, "at 0°")));
    must(ops.sketch.dimension({ entities: [l, "x"], value: 12 }, meta(ops, "12 from x")));
    expect(view(ops).constraints.some((k) => k.kind.kind === "parallel")).toBe(false);
  });
});


describe("steps that share a sketch axis line", () => {
  /** Two vertical lines, each mirrored onto itself about `x` by its own Symmetry step: [step A, step B]. */
  function twoOnX(ops: PilotCadOps): [string, string] {
    must(ops.sketch.line({ points: [[-6, 4], [-6, -6]], infer: false }, meta(ops, "l1")));
    must(ops.sketch.line({ points: [[-3, 4], [-3, -6]], infer: false }, meta(ops, "l2")));
    const a = must(ops.sketch.constraintSymmetry({ a: "l1.start", b: "l1.end", line: "x" }, meta(ops, "l1 about x")));
    const b = must(ops.sketch.constraintSymmetry({ a: "l2.start", b: "l2.end", line: "x" }, meta(ops, "l2 about x")));
    return [a.feature, b.feature];
  }

  // Value: protects=a later step that named `x` stays on the x axis when the step that first made the axis line is
  // amended to `y`; fails_when=the amend's re-run gives the new y-axis line the old x-axis line's id, so the later step's
  // Symmetry follows it onto y; why_new=the adversarial review of 2026-11-22's /ship (reproduced: l2 mirrored about y);
  // seam=none; no_claim=Mirror and dimensions on an axis (the same shared line).
  it("keeps a later step on x when the step that made the x axis line is amended to y", () => {
    const ops = open();
    const [a] = twoOnX(ops);
    must(ops.amend(a, { a: "l1.start", b: "l1.end", line: "y" }, meta(ops, "l1 about y instead")));
    // l2 stays symmetric about x: its ends at the same x, mirrored in y.
    const [s, e] = [pt(ops, "l2.start"), pt(ops, "l2.end")];
    expectClose(s[0], e[0], 1e-6);
    expectClose(s[1], -e[1], 1e-6);
    // l1 is now symmetric about y: its ends at the same y, mirrored in x.
    const [s1, e1] = [pt(ops, "l1.start"), pt(ops, "l1.end")];
    expectClose(s1[1], e1[1], 1e-6);
    expectClose(s1[0], -e1[0], 1e-6);
    expect(axisLines(ops).map(([axis]) => axis).sort()).toEqual(["x", "y"]);
  });

  // Value: protects=a later step that named `x` still builds when the step that first made the axis line is retracted:
  // the axis line comes back for it; fails_when=the later step is unbuildable ("no sketch curve l3") though `x` exists;
  // why_new=same review; seam=none; no_claim=a log recorded before axes were recorded on later steps.
  it("rebuilds the axis line for a later step when the step that made it is retracted", () => {
    const ops = open();
    const [a, b] = twoOnX(ops);
    must(ops.retract(a, meta(ops, "drop l1's symmetry")));
    expect(ops.getState().steps.find((s) => s.stepId === b)!.status).toBe("ok");
    const [s, e] = [pt(ops, "l2.start"), pt(ops, "l2.end")];
    expectClose(s[0], e[0], 1e-6);
    expectClose(s[1], -e[1], 1e-6);
    const fresh = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((x) => x.entry));
    expect(fresh.getState().steps.find((st) => st.stepId === b)!.status).toBe("ok");
  });
});
