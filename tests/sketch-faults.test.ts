// Faults found where the eight sketch packages meet (TODOS.md "Sketch packages: where the merged features collide"),
// each pinned by the calls that showed it, made through PilotCadOps as an agent would. Expected values are upstream's
// (solidcraft crates/engine/src/cmd/sketch_modify.rs, crates/sketch/src/solver.rs) where upstream has them.

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import { curveRolePoint, resolvePoint, type SketchArc } from "../src/sketch/model.js";
import { box, expectClose, kernel, meta, must, refused, solver } from "./support.js";

function open(): PilotCadOps {
  const ops = new PilotCadOps(kernel, solver);
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
  return ops;
}

const view = (ops: PilotCadOps) => ops.sketches().at(-1)!;
/** The open sketch as a model, for the model's own helpers. */
const model = (ops: PilotCadOps) => ({ points: view(ops).points.map((p) => ({ ...p, pos: [...p.pos] as [number, number] })), curves: [...view(ops).curves], constraints: [...view(ops).constraints], counters: {} }) as never;
const arc = (ops: PilotCadOps, id: string) => view(ops).curves.find((c) => c.id === id) as SketchArc;
/** Where `<curve>.<role>` is: the point the role names, as a constraint or a Break naming it would find it. */
const at = (ops: PilotCadOps, ref: string) => {
  const id = resolvePoint(model(ops), ref);
  expect(id, ref).not.toBeNull();
  return view(ops).points.find((p) => p.id === id)!.pos;
};

/** A clockwise centre-point arc about the origin from [10, 0] round through [0, −10] to [0, 10] (three quarters). */
function clockwiseArc(ops: PilotCadOps): void {
  must(ops.sketch.arcCenterPoint({ center: [0, 0], start: [10, 0], end: [0, 10], clockwise: true }, meta(ops, "a clockwise arc")));
  expect(arc(ops, "a1").reversed).toBe(true);
}

describe("clockwise arcs cut into pieces, named as upstream names them", () => {
  // Upstream remove_piece swaps only the curves' `kind` when the piece that keeps the id is the one removed
  // (sketch_modify.rs remove_piece, "The original curve keeps its id"): `reversed` stays with the id, so `a1.start` is
  // still where the arc was drawn from.
  it("Trim of the piece at a clockwise arc's end keeps the arc clockwise, its start where it was drawn from", () => {
    const ops = open();
    clockwiseArc(ops);
    must(ops.sketch.line({ points: [[-20, -5], [20, -5]] }, meta(ops, "a line across it")));
    must(ops.sketch.trim({ curve: "a1", at: [0, 10] }, meta(ops, "trim the piece at its end")));
    expect(arc(ops, "a1").reversed).toBe(true);
    expectClose(at(ops, "a1.start"), [10, 0], 1e-6);
    expectClose(at(ops, "a1.end"), [-Math.sqrt(75), -5], 1e-6); // the cut, on the line
    // The arc's own start point keeps its name: it is still the start.
    expect(curveRolePoint(arc(ops, "a1"), "start")).toBe("a1.start");
    expect(view(ops).report.status).toBe("ok");
  });

  // Upstream split_at builds the new pieces with `reversed: false` (sketch_modify.rs split_at's `push`), and so does
  // NuoCAD, to keep ports simple: the arc keeps its id and its direction, and its new piece runs anticlockwise, so its
  // `start` is the cut, not the end the arc was drawn from.
  it("Break of a clockwise arc keeps the arc clockwise and builds the new piece anticlockwise, as upstream", () => {
    const ops = open();
    clockwiseArc(ops);
    must(ops.sketch.break({ curve: "a1", points: [[0, -10]] }, meta(ops, "break it at the bottom")));
    expect(arc(ops, "a1").reversed).toBe(true);
    expect(arc(ops, "a2").reversed).toBe(false);
    expectClose(at(ops, "a1.start"), [0, -10], 1e-6);
    expectClose(at(ops, "a1.end"), [0, 10], 1e-6);
    expectClose(at(ops, "a2.start"), [0, -10], 1e-6); // the cut
    expectClose(at(ops, "a2.end"), [10, 0], 1e-6); // where the arc was drawn from
    expect(resolvePoint(model(ops), "a2.start")).toBe(resolvePoint(model(ops), "a1.start"));
  });

  // Upstream offset_side adds the copy with add_arc, not reversed (sketch_modify.rs offset_side), and so does NuoCAD:
  // a clockwise arc's copy runs anticlockwise, its `start` beside its source's end.
  it("an offset copy of a clockwise arc runs anticlockwise, as upstream", () => {
    const ops = open();
    clockwiseArc(ops);
    must(ops.sketch.offset({ curves: ["a1"], distance: 2 }, meta(ops, "offset it")));
    const copy = view(ops).curves.find((c) => c.id !== "a1" && c.type === "arc") as SketchArc;
    expect(copy.reversed).toBe(false);
    expectClose(at(ops, `${copy.id}.start`), [0, 8], 1e-6);
    expectClose(at(ops, `${copy.id}.end`), [8, 0], 1e-6);
  });

  // Upstream copy_through: `reversed: if flip { !cu.reversed } else { cu.reversed }`, so a mirrored copy's start is the
  // image of its source's start.
  it("a mirrored copy of an arc starts at the image of the arc's start", () => {
    for (const clockwise of [false, true]) {
      const ops = open();
      must(ops.sketch.line({ points: [[0, -20], [0, 20]] }, meta(ops, "the mirror line")));
      must(ops.sketch.arcCenterPoint({ center: [10, 0], start: [15, 0], end: [10, 5], clockwise }, meta(ops, "an arc")));
      const made = must(ops.sketch.mirror({ entities: ["a1"], line: "l1" }, meta(ops, "mirror it")));
      const copy = made.created!.curves[0]!;
      expect(arc(ops, copy).reversed, `clockwise: ${clockwise}`).toBe(!clockwise);
      expectClose(at(ops, `${copy}.start`), [-15, 0], 1e-6);
      expectClose(at(ops, `${copy}.end`), [-10, 5], 1e-6);
    }
  });
});

describe("refusals name what refuses", () => {
  // Upstream's chamfer cuts a corner of two lines only (sketch_modify.rs chamfer_corner → corner, which refuses a curve
  // that is not a line), while its fillet rounds a line and an arc (fillet_corner → round_corner). The refusal said
  // "fillets and chamfers work on two lines", which a fillet of the same pair contradicts.
  it("a chamfer of a line and an arc says a chamfer takes two lines, and that Fillet rounds the pair", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [10, 0]] }, meta(ops, "a line")));
    must(ops.sketch.arcThreePoint({ start: [10, 0], through: [15, 5], end: [20, 0] }, meta(ops, "an arc from its end")));
    const why = refused(ops.sketch.chamferEqualDistance({ a: "l1", b: "a1", distance: 1 }, meta(ops, "chamfer them")), "BadParams").what;
    expect(why).toContain("a chamfer cuts a corner of two lines");
    expect(why).toContain("a1 is an arc");
    expect(why).toContain("Fillet");
    expect(why).not.toContain("fillets and chamfers");
    // The fillet the message points to takes the pair.
    must(ops.sketch.fillet({ a: "l1", b: "a1", radius: 1 }, meta(ops, "round them")));
  });

  // Value: protects=Fillet of a whole circle and a line that never reach it says they do not meet (corners.ts
  // openCircleCorner, upstream sketch_modify.rs's "the circle and the other curve do not meet"), and Chamfer names a
  // circle without pointing at Fillet; fails_when=the shared "fillets and chamfers" text or chamfer's wording comes back
  // for a fillet; why_new=only the chamfer arm was tested; seam=none; no_claim=which corners roundCorner rounds.
  it("a fillet of a line and a circle that do not meet says so; a chamfer names the circle and no Fillet", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, 0], [10, 0]] }, meta(ops, "a line")));
    must(ops.sketch.circleCenter({ center: [20, 0], radius: 3 }, meta(ops, "a circle")));
    const entries = ops.entries().length;
    const fillet = refused(ops.sketch.fillet({ a: "l1", b: "c1", radius: 1 }, meta(ops, "round them")), "BadParams").what;
    expect(fillet).toContain("the circle and the other curve do not meet: there is no corner to round");
    expect(fillet).not.toMatch(/fillets and chamfers|a chamfer/);
    const chamfer = refused(ops.sketch.chamferEqualDistance({ a: "l1", b: "c1", distance: 1 }, meta(ops, "chamfer them")), "BadParams").what;
    expect(chamfer).toContain("a chamfer cuts a corner of two lines, and c1 is a circle");
    expect(chamfer).not.toContain("Fillet");
    expect(ops.entries()).toHaveLength(entries);
  });

  // Move, Trim and Fillet of projected geometry name Break Link (sketchops.ts applySketchEdit, upstream curve_by_id's
  // "projected from the model — use Break Link"); a drag said "its constraints hold it where it is", though no
  // constraint of the sketch holds it.
  it("a drag of projected geometry names Break Link", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { extrude } = box(ops);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch on XY")));
    const r = must(ops.sketch.project({ refs: [{ edge: { step: extrude.feature, role: "side:l3|top" } }] }, meta(ops, "the back top edge")));
    const line = r.created!.curves[0]!;
    const end = (view(ops).curves.find((c) => c.id === line) as { start: string }).start;
    for (const entity of [line, end]) {
      const why = refused(ops.sketch.drag({ entity, to: [20, 40] }, meta(ops, "drag it")), "BadParams").what;
      expect(why, entity).toContain("projected from the model");
      expect(why, entity).toContain("Break Link");
      expect(why, entity).not.toContain("its constraints hold it");
    }
  });
});

describe("faults inside one package", () => {
  // Upstream solves a point-to-circle distance as a signed gap on the side the dimension was placed on (solver.rs
  // point_circle_gap: d − r outside, r − d with `inside`), so the point keeps its side whatever else the solve moves
  // (circle_edge_tests.rs a_point_to_circle_distance_places_the_point_its_gap_from_the_edge: "on the side it was drawn
  // on"). planegcs's p2cdistance reads |d − r| and takes the side the point is on at each iteration.
  it("a point held 3 mm outside (or inside) a circle keeps its side when a line distance to the circle is added", () => {
    for (const [y, inside] of [[-8, false], [-2, true]] as const) {
      const ops = open();
      must(ops.sketch.circleCenter({ center: [0, 0], radius: 5 }, meta(ops, "a circle on the origin")));
      must(ops.sketch.dimension({ entities: ["c1"], value: 10 }, meta(ops, "its diameter")));
      must(ops.sketch.point({ point: [0, y] }, meta(ops, "a point")));
      const p = view(ops).points.at(-1)!.id;
      must(ops.sketch.dimension({ entities: [p, "c1"], value: 3 }, meta(ops, "3 from the circle's edge")));
      expect(view(ops).constraints.at(-1)!.kind).toMatchObject({ kind: "point_circle_distance", value: 3, ...(inside ? { inside: true } : {}) });
      must(ops.sketch.line({ points: [[-20, -30], [20, -30]] }, meta(ops, "a line below")));
      must(ops.sketch.dimension({ entities: ["l1", "c1"], value: 12 }, meta(ops, "12 from the circle's edge")));
      const v = view(ops);
      expect(v.report.status).toBe("ok");
      const q = v.points.find((x) => x.id === p)!.pos;
      expectClose(Math.hypot(q[0], q[1]), inside ? 2 : 8, 1e-6);
      expectClose((v.curves.find((c) => c.id === "c1") as { r: number }).r, 5, 1e-9);
    }
  });

  // Upstream move_copy moves an ellipse with its axis lines, and an axis line with its ellipse (sketch_modify.rs
  // with_ellipse_axes: "an ellipse, or one of its axes, moved, turned or scaled takes the rest along, as a drag does,
  // instead of leaving the axes behind its centre or pulling an axis off the ellipse").
  it("Move of an ellipse drawn with its axes takes the axes along, and keeps its shape", () => {
    for (const entities of [["e1"], ["l2"]]) {
      const ops = open();
      must(ops.sketch.ellipse({ center: [20, 5], major: [28, 10], minor_radius: 4 }, meta(ops, "an ellipse with its axes")));
      const before = new Map(view(ops).points.map((p) => [p.id, p.pos] as const));
      must(ops.sketch.move({ entities, translate: [0, 10] }, meta(ops, "move it up")));
      const v = view(ops);
      expect(v.report.status).toBe("ok");
      expectClose((v.curves.find((c) => c.id === "e1") as { r: number }).r, 4, 1e-9);
      // Every point of the ellipse and its axes moved up by 10, and nothing else did.
      for (const p of v.points) expectClose(p.pos, p.id === "origin" ? [0, 0] : [before.get(p.id)![0], before.get(p.id)![1] + 10], 1e-9);
    }
  });

  // Upstream mirror holds each copied point symmetric to its original (sketch_modify.rs mirror: a Symmetric per point
  // of the point map), an arc's centre and both ends. planegcs keeps an arc's ends at one radius from its centre itself
  // (arc_rules), so the third Symmetric repeats what the other two and the copy's own rules already hold: it was named
  // redundant, and a Move of the arc then failed to solve. The constraints stay upstream's; the solve holds one end of
  // the copy by the arc's sweep instead (planegcs-mirror.ts).
  it("Mirror of an arc reports nothing redundant, and a Move of the arc then solves with the copy following", () => {
    const arcs: [string, (ops: PilotCadOps) => unknown][] = [
      ["three-point", (ops) => must(ops.sketch.arcThreePoint({ start: [5, 5], through: [10, 10], end: [15, 5] }, meta(ops, "an arc")))],
      ["centre-point", (ops) => must(ops.sketch.arcCenterPoint({ center: [10, 5], start: [15, 5], end: [10, 10] }, meta(ops, "an arc")))],
      ["clockwise", (ops) => must(ops.sketch.arcCenterPoint({ center: [10, 5], start: [15, 5], end: [10, 10], clockwise: true }, meta(ops, "an arc")))],
    ];
    const axes: [string, [number, number][]][] = [["vertical", [[0, -20], [0, 20]]], ["horizontal", [[-20, 0], [20, 0]]], ["slanted", [[-20, -20], [20, 20]]]];
    for (const [kind, draw] of arcs) {
      for (const [axis, ends] of axes) {
        const label = `${kind} arc, ${axis} mirror`;
        const ops = open();
        must(ops.sketch.line({ points: ends }, meta(ops, "the mirror line")));
        draw(ops);
        const copy = must(ops.sketch.mirror({ entities: ["a1"], line: "l1" }, meta(ops, "mirror it"))).created!.curves[0]!;
        expect(view(ops).report, label).toMatchObject({ status: "ok", redundant: [] });
        must(ops.sketch.move({ entities: ["a1"], translate: [3, 2] }, meta(ops, "move the arc")));
        expect(view(ops).report, label).toMatchObject({ status: "ok", redundant: [] });
        // The copy is the moved arc's mirror image, point for point.
        const [a, b] = ends.map((q) => [q[0], q[1]] as [number, number]) as [[number, number], [number, number]];
        const u = [b[0] - a[0], b[1] - a[1]], n = Math.hypot(u[0]!, u[1]!), d = [u[0]! / n, u[1]! / n];
        const reflect = (q: readonly number[]) => {
          const t = (q[0]! - a[0]) * d[0]! + (q[1]! - a[1]) * d[1]!, f = [a[0] + d[0]! * t, a[1] + d[1]! * t];
          return [2 * f[0]! - q[0]!, 2 * f[1]! - q[1]!];
        };
        for (const role of ["start", "end", "center"]) expectClose(at(ops, `${copy}.${role}`), reflect(at(ops, `a1.${role}`)), 1e-6);
        must(ops.sketch.finish({}, meta(ops, "finish")));
      }
    }
  });

  // Value: protects=an arc with an end on the mirror line (that end is its own image, shared by the copy: planegcs-mirror
  // imageOf's `true`, and the chain's held end chosen there) mirrors and then moves with nothing redundant;
  // fails_when=the shared end is not paired, or the sweep relaxes the wrong end; why_new=the test above has no end on the
  // line; seam=none; no_claim=chains of arcs about one centre.
  it("Mirror of an arc ending on the mirror line reports nothing redundant, and a Move of the arc then solves", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, -20], [0, 20]] }, meta(ops, "the mirror line")));
    must(ops.sketch.arcCenterPoint({ center: [10, 0], start: [0, 0], end: [10, 10] }, meta(ops, "an arc from the line")));
    const copy = must(ops.sketch.mirror({ entities: ["a1"], line: "l1" }, meta(ops, "mirror it"))).created!.curves[0]!;
    expect(view(ops).report).toMatchObject({ status: "ok", redundant: [] });
    must(ops.sketch.move({ entities: ["a1"], translate: [0, 3] }, meta(ops, "move the arc")));
    expect(view(ops).report).toMatchObject({ status: "ok", redundant: [] });
    // The copy is the moved arc's image about x = 0 point for point (`<copy>.start` names the image of the arc's start,
    // on the line, so the same place).
    for (const role of ["start", "end", "center"]) {
      const q = at(ops, `a1.${role}`);
      expectClose(at(ops, `${copy}.${role}`), [-q[0]!, q[1]!], 1e-6);
    }
    expectClose(at(ops, `${copy}.start`), at(ops, "a1.start"), 1e-6);
  });

  // Value: protects=a circle broken into pieces that share their ends (one cycle of arcs about one centre), mirrored, then
  // a piece moved: the step lands solved, the copies following; fails_when=planegcs holds every arc by all four of its
  // rules, so each cycle carries one dependent radius equation and, with the copies' cycle beside the originals', its
  // diagnosis names the arcs conflicting after the Move (TODOS "A mirrored broken circle fails after a Move", reproduced:
  // status failed, conflicting [c1, a1, a2, a3]); why_new=the tests above mirror one arc, no cycle; seam=planegcs-arcs.ts
  // cycleClosingArcs; no_claim=arcs joined by Coincident with separate centres (no cycle about one centre).
  it("a circle broken into pieces, mirrored, solves after a Move of any piece, the copies following", () => {
    const axes: [string, [number, number][]][] = [["vertical", [[0, -20], [0, 20]]], ["slanted", [[-20, -20], [20, 20]]]];
    const cuts: [string, [number, number][]][] = [["two", [[15, 5], [5, 5]]], ["three", [[15, 5], [5, 5], [10, 0]]]];
    for (const [axis, ends] of axes) {
      for (const [pieces, points] of cuts) {
        for (const moved of ["c1", "a1"]) {
          const label = `${pieces} pieces, ${axis} mirror, ${moved} moved`;
          const ops = open();
          must(ops.sketch.line({ points: ends }, meta(ops, "the mirror line")));
          must(ops.sketch.circleCenter({ center: [10, 5], radius: 5 }, meta(ops, "a circle")));
          must(ops.sketch.break({ curve: "c1", points }, meta(ops, "break it")));
          const seeds = view(ops).curves.filter((c) => c.type === "arc").map((c) => c.id);
          expect(seeds, label).toHaveLength(points.length);
          const copies = must(ops.sketch.mirror({ entities: seeds, line: "l1" }, meta(ops, "mirror the pieces"))).created!.curves;
          expect(view(ops).report, label).toMatchObject({ status: "ok", redundant: [], conflicting: [] });
          const moving = must(ops.sketch.move({ entities: [moved], translate: [3, 2] }, meta(ops, "move a piece")));
          expect(moving.evaluation.sketch, label).toMatchObject({ status: "ok", conflicting: [] });
          expect(view(ops).report, label).toMatchObject({ status: "ok", redundant: [], conflicting: [] });
          // Each copy is its piece's image. (Where the pieces end up is the solve's compromise between the moved pieces
          // and the copies still where they were: upstream's move_copy solves without holding them either.)
          const [a, b] = ends as [[number, number], [number, number]];
          const d = [(b[0] - a[0]) / Math.hypot(b[0] - a[0], b[1] - a[1]), (b[1] - a[1]) / Math.hypot(b[0] - a[0], b[1] - a[1])] as const;
          const reflect = (q: readonly number[]) => {
            const t = (q[0]! - a[0]) * d[0] + (q[1]! - a[1]) * d[1], f = [a[0] + d[0] * t, a[1] + d[1] * t];
            return [2 * f[0]! - q[0]!, 2 * f[1]! - q[1]!];
          };
          seeds.forEach((seed, i) => {
            for (const role of ["start", "end", "center"]) expectClose(at(ops, `${copies[i]}.${role}`), reflect(at(ops, `${seed}.${role}`)), 1e-6);
          });
          must(ops.sketch.finish({}, meta(ops, "finish")));
        }
      }
    }
  });

  // Value: protects=a cycle of arcs about centres a Concentric holds together (two half circles drawn apart, sharing
  // both ends) is found as one centre's cycle: after a Mirror and a Move of one arc the sketch keeps the freedoms it had
  // before the Mirror (the copies add none); fails_when=planegcs-arcs.ts cycleClosingArcs stops joining a Concentric's
  // centres, so the closing arc keeps its dependent radius equation and the Move's report counts one freedom too few
  // (dof 8 for 9, seen by mutation); why_new=the test above breaks one circle, whose pieces' centres a Coincident joins;
  // seam=none; no_claim=the Mirror step's own report (the copies' centres, tied by Symmetric only, form no cycle there).
  it("two arcs about concentric centres, sharing both ends, keep the sketch's freedoms after a Mirror and a Move", () => {
    const ops = open();
    must(ops.sketch.line({ points: [[0, -20], [0, 20]] }, meta(ops, "the mirror line")));
    must(ops.sketch.arcCenterPoint({ center: [10, 5], start: [15, 5], end: [5, 5], connect: false }, meta(ops, "the upper half")));
    must(ops.sketch.arcCenterPoint({ center: [10, 5], start: "a1.end", end: "a1.start", connect: false }, meta(ops, "the lower half")));
    expect(arc(ops, "a2").center, "drawn about a centre of its own").not.toBe(arc(ops, "a1").center);
    must(ops.sketch.constraintConcentric({ a: "a1", b: "a2" }, meta(ops, "one centre")));
    const before = view(ops).report;
    expect(before).toMatchObject({ status: "ok", redundant: [], conflicting: [] });
    must(ops.sketch.mirror({ entities: ["a1", "a2"], line: "l1" }, meta(ops, "mirror both")));
    const moving = must(ops.sketch.move({ entities: ["a1"], translate: [3, 2] }, meta(ops, "move one")));
    expect(moving.evaluation.sketch).toMatchObject({ status: "ok", conflicting: [] });
    expect(view(ops).report).toMatchObject({ status: "ok", redundant: [], conflicting: [], dof: before.dof });
  });
});
