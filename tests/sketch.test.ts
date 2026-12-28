// The sketch vocabulary (sketch.line, circles, arcs, points, the constraint commands, sketch.dimension, construction,
// delete) and the profiles extrude builds from. Oracle cases are solidcraft's tests/oracle/{02-cylinder,
// 19-l-bracket-constrained,20-slot-constrained,25-sketch-triangle}/expected.json, copied as data (ATTRIBUTION.md);
// their recipes' entities, constraints and dimensions are sent as the commands upstream's recipe translator sends.

import { describe, expect, it } from "vitest";
import { MAX_LIST, MODEL_RANGE_MM, PilotCadOps, type OpResult } from "../src/ops/cadops.js";
import { autoOrientation, holdTries, midpointOrientation, SKETCH_EDIT_KEYS, type SketchEditCommand } from "../src/ops/sketchops.js";
import { findProfiles } from "../src/sketch/profiles.js";
import { addCircle, addLine, addPoint, emptySketch, MAX_ENTITIES } from "../src/sketch/model.js";
import { Replayer } from "../src/ops/replay.js";
import { DocumentLog } from "../src/log/document.js";
import type { SketchDecision } from "../src/ops/sketchops.js";
import { expectClose, kernel, meta, must, refused, solver } from "./support.js";

const ORACLE = {
  "02-cylinder": { source: "analytic", volume_mm3: 35342.917352885175, area_mm2: 6126.105674500097, center_of_mass: [0.0, 0.0, 25.0], bbox: { min: [-15.0, -15.0, 0.0], max: [15.0, 15.0, 50.0] }, faces: 3 },
  "19-l-bracket-constrained": { source: "analytic", volume_mm3: 14720.0, area_mm2: 5472.0, center_of_mass: [20.956521739130434, 10.956521739130435, 10.0], bbox: { min: [0.0, 0.0, 0.0], max: [60.0, 40.0, 20.0] }, faces: 8 },
  "20-slot-constrained": { source: "analytic", volume_mm3: 2965.4866776461627, area_mm2: 1774.6902302738526, center_of_mass: [20.0, 0.0, 2.5], bbox: { min: [-6.0, -6.0, 0.0], max: [46.0, 6.0, 5.0] }, faces: 6 },
  "25-sketch-triangle": { source: "analytic", volume_mm3: 4032.1546015511467, area_mm2: 2274.0990841900384, center_of_mass: [22.87457478565265, 10.752412270803058, 2.5], bbox: { min: [0.0, 0.0, 0.0], max: [50.0, 32.257236812409175, 5.0] }, faces: 5 },
} as const;

type Measures = ReturnType<PilotCadOps["getState"]>["bodies"][number]["measures"];

function expectOracle(m: Measures, e: (typeof ORACLE)[keyof typeof ORACLE], tol = 1e-6) {
  expectClose(m.volume_mm3, e.volume_mm3, tol);
  expectClose(m.area_mm2, e.area_mm2, tol);
  expectClose(m.center_of_mass, e.center_of_mass, tol);
  expectClose(m.bbox.min, e.bbox.min, tol);
  expectClose(m.bbox.max, e.bbox.max, tol);
  expect(m.faces).toBe(e.faces);
}

function sketchOn(ops: PilotCadOps) {
  return must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
}

function body(ops: PilotCadOps, name?: string): Measures {
  const b = ops.getState().bodies.find((x) => !name || x.name === name);
  if (!b) throw new Error("no body");
  return b.measures;
}

function view(ops: PilotCadOps) {
  return ops.sketches().at(-1)!;
}

function pos(ops: PilotCadOps, ref: string): readonly [number, number] {
  const v = view(ops);
  const p = v.points.find((x) => x.id === ref);
  if (!p) throw new Error(`no point ${ref}`);
  return p.pos;
}

describe("oracle cases built from the sketch vocabulary", () => {
  it("02-cylinder: a circle on XY extruded 50 mm", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    const c = must(ops.sketch.circleCenter({ center: [0, 0], radius: 15 }, meta(ops, "the cylinder's outline")));
    expect(c.created).toEqual({ points: ["c1.center"], curves: ["c1"], constraints: ["k1"], dimensions: [] }); // the centre lands on the origin
    must(ops.sketch.finish({}, meta(ops, "done")));
    const e = must(ops.solid.extrude({ distance: 50, profiles: [{ curves: ["c1"] }], name: "Cylinder" }, meta(ops, "height")));
    expect(e.faces!.map((f) => f.role).sort()).toEqual(["bottom", "side:c1", "top"]);
    expectOracle(body(ops), ORACLE["02-cylinder"]);
  });

  it("19-l-bracket-constrained: six lines solved by axis constraints and four dimensions", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.line({ points: [[1, 1], [55, -2], [57, 9], [10, 7], [9, 45], [-1, 38]], closed: true }, meta(ops, "a rough L")));
    for (const l of ["l1", "l3", "l5"]) must(ops.sketch.constraintHorizontalVertical({ line: l, mode: "horizontal" }, meta(ops, `${l} level`)));
    for (const l of ["l2", "l4", "l6"]) must(ops.sketch.constraintHorizontalVertical({ line: l, mode: "vertical" }, meta(ops, `${l} plumb`)));
    must(ops.sketch.constraintCoincident({ a: "l1.start", b: "origin" }, meta(ops, "corner on the origin")));
    must(ops.sketch.dimension({ entities: ["l1.start", "l1.end"], type: "horizontal", value: 60 }, meta(ops, "60 long")));
    must(ops.sketch.dimension({ entities: ["l2.start", "l2.end"], type: "vertical", value: 8 }, meta(ops, "8 thick")));
    must(ops.sketch.dimension({ entities: ["l6.start", "l6.end"], type: "vertical", value: 40 }, meta(ops, "40 tall")));
    const last = must(ops.sketch.dimension({ entities: ["l5.start", "l5.end"], type: "horizontal", value: 8 }, meta(ops, "8 thick")));
    expect(last.evaluation.sketch).toMatchObject({ status: "ok", dof: 0 });
    expect(view(ops).determined!.curves).toHaveLength(6); // fully constrained: every curve determined
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 20, name: "LBracket" }, meta(ops, "20 deep")));
    expectOracle(body(ops), ORACLE["19-l-bracket-constrained"]);
  });

  it("20-slot-constrained: two centre-point arcs and two lines held tangent", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.arcCenterPoint({ center: [1, 1], start: [1, 7], sweep: 180 }, meta(ops, "left cap")));
    must(ops.sketch.arcCenterPoint({ center: [37, 2], start: [37, -3], sweep: 180 }, meta(ops, "right cap")));
    must(ops.sketch.line({ points: ["a1.end", "a2.start"] }, meta(ops, "lower side")));
    must(ops.sketch.line({ points: ["a2.end", "a1.start"] }, meta(ops, "upper side")));
    must(ops.sketch.constraintCoincident({ a: "a1.center", b: "origin" }, meta(ops, "left centre on the origin")));
    for (const [a, b] of [["a1", "l1"], ["l1", "a2"], ["a2", "l2"], ["l2", "a1"]] as const) must(ops.sketch.constraintTangent({ a, b }, meta(ops, `${a} tangent to ${b}`)));
    must(ops.sketch.constraintEqual({ a: "a1", b: "a2" }, meta(ops, "equal caps")));
    must(ops.sketch.constraintHorizontalVertical({ line: "l1", mode: "horizontal" }, meta(ops, "level")));
    must(ops.sketch.dimension({ entities: ["a1"], type: "radius", value: 6 }, meta(ops, "R6")));
    must(ops.sketch.dimension({ entities: ["a1.center", "a2.center"], type: "horizontal", value: 40 }, meta(ops, "40 between centres")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 5, name: "Slot" }, meta(ops, "5 thick")));
    expectOracle(body(ops), ORACLE["20-slot-constrained"]);
  });

  it("25-sketch-triangle: two lengths and the angle at the origin", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.line({ points: [[2, 1], [45, 3], [22, 35]], closed: true }, meta(ops, "a rough triangle")));
    must(ops.sketch.constraintCoincident({ a: "l1.start", b: "origin" }, meta(ops, "on the origin")));
    must(ops.sketch.constraintHorizontalVertical({ line: "l1", mode: "horizontal" }, meta(ops, "level base")));
    must(ops.sketch.dimension({ entities: ["l1.start", "l1.end"], value: 50 }, meta(ops, "base 50")));
    must(ops.sketch.dimension({ entities: ["l2.start", "l2.end"], value: 45 }, meta(ops, "side 45")));
    const angle = must(ops.sketch.dimension({ entities: ["l1", "l3"], value: 60, text_at: [8, 4] }, meta(ops, "60° at the origin")));
    expect(angle.evaluation.sketch).toMatchObject({ dof: 0 });
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 5, name: "Triangle" }, meta(ops, "5 thick")));
    expectOracle(body(ops), ORACLE["25-sketch-triangle"]);
  });
});

describe("drawing", () => {
  // Value: protects=upstream #11595 (03b5248dc): a line refuses ends closer than the connect distance, where both would be
  // connected to one point, and ends that would each be tied to the same existing point; fails_when=the threshold stays
  // 1e-9 (a 1e-7 mm line at the origin lands with both ends tied to the origin, a line of length zero) or only the ends'
  // distance is compared (ends 1.5e-6 mm apart about the origin both tie to it), also on a polyline's later and closing
  // segments; why_new=solidcraft sync to 22aa00d00726
  // (reproduced before the port), the snap-target row from /ship review run 2 (Codex);
  // seam=none; no_claim=the drawing tool's own click distance.
  it("refuses a line whose ends would connect to one point", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    expect(refused(ops.sketch.line({ points: [[0, 0], [1e-7, 0]] }, meta(ops, "a line too short to have two ends")), "BadParams").what).toContain("zero-length");
    expect(refused(ops.sketch.line({ points: [[5, 5], [5 + 5e-7, 5], [9, 9]] }, meta(ops, "a polyline with a too-short first segment")), "BadParams").what).toContain("zero-length");
    must(ops.sketch.line({ points: [[5, 5], [5 + 2e-6, 5]] }, meta(ops, "just past the connect distance")));
    // Ends 1.5e-6 mm apart that would each be tied to the origin (/ship review, Codex); free ends there are a line.
    expect(refused(ops.sketch.line({ points: [[-7.5e-7, 0], [7.5e-7, 0]] }, meta(ops, "both ends onto the origin")), "BadParams").what).toContain("zero-length");
    must(ops.sketch.line({ points: [[-7.5e-7, 0], [7.5e-7, 0]], connect: false }, meta(ops, "the same ends, tied to nothing")));
    // On a polyline's later segments and its closing segment too, whose first end is a point the command just made.
    expect(refused(ops.sketch.line({ points: [[5, 5], [-7.5e-7, 0], [7.5e-7, 0]] }, meta(ops, "the second segment onto the origin")), "BadParams").what).toContain("zero-length");
    expect(refused(ops.sketch.line({ points: [[7.5e-7, 0], [5, 5], [-7.5e-7, 0]], closed: true }, meta(ops, "the closing segment onto the origin")), "BadParams").what).toContain("zero-length");
  });

  // Value: protects=a chained line shares its points, `infer` adds H/V only where exactly axis-aligned, a point landing
  // on the origin is tied to it, and the closed chain is a profile; fails_when=chained refs make new points, infer adds
  // constraints to slanted lines, or connect stops tying exact landings; why_new=the line tool sends these; seam=none.
  it("chains lines through shared points, infers axis constraints and connects to the origin", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    const a = must(ops.sketch.line({ points: [[0, 0], [30, 0]], infer: true }, meta(ops, "base")));
    expect(a.created).toEqual({ points: ["l1.start", "l1.end"], curves: ["l1"], constraints: ["k1", "k2"], dimensions: [] }); // horizontal, then tied to the origin
    const b = must(ops.sketch.line({ points: ["l1.end", [30, 20]], infer: true }, meta(ops, "right side")));
    // Vertical and (it starts from l1 exactly square) nothing more: a perpendicular between two axis lines is implied.
    expect(b.created).toEqual({ points: ["l2.end"], curves: ["l2"], constraints: ["k3"], dimensions: [] });
    const c = must(ops.sketch.line({ points: ["l2.end", [5, 25], "l1.start"], infer: true }, meta(ops, "close it")));
    expect(c.created!.points).toEqual(["l3.end"]); // the chain ends on l1.start: no new point there
    const v = view(ops);
    expect(v.profiles).toHaveLength(1);
    expect(v.profiles[0]!.curves.slice().sort()).toEqual(["l1", "l2", "l3", "l4"]);
    expectClose(v.profiles[0]!.area, 625, 1e-6); // shoelace of (0,0) (30,0) (30,20) (5,25)
    expect(v.report.dof).toBeGreaterThan(0);
  });

  // Value: protects=upstream infer_at_start's positive cases: a line drawn on from an arc's end along its tangent gets
  // a tangent constraint, and one drawn square off a slanted line's end a perpendicular; fails_when=inference only
  // ever adds H/V (the existing case covers the implied perpendicular it must skip); why_new=pre-landing coverage
  // audit; seam=none.
  it("infers tangency and perpendicularity at a line's start", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.arcCenterPoint({ center: [0, 0], start: [10, 0], sweep: 45 }, meta(ops, "an eighth of a turn")));
    const e = pos(ops, "a1.end");
    const t = must(ops.sketch.line({ points: ["a1.end", [e[0] - 5, e[1] + 5]], infer: true }, meta(ops, "on along the tangent")));
    const kinds = (r: OpResult) => view(ops).constraints.filter((c) => r.created!.constraints.includes(c.id)).map((c) => c.kind.kind);
    expect(kinds(t)).toEqual(["tangent"]);
    must(ops.sketch.line({ points: [[30, 0], [40, 10]] }, meta(ops, "a slant")));
    const q = must(ops.sketch.line({ points: ["l2.end", [50, 0]], infer: true }, meta(ops, "square off it")));
    expect(kinds(q)).toEqual(["perpendicular"]);
  });

  // Value: protects=a sketch stays bounded: a list past MAX_LIST is refused at the boundary and a sketch past
  // MAX_ENTITIES entities is refused by the edit that would pass it, with nothing appended; fails_when=either bound
  // goes and an agent can grow a sketch without limit; why_new=pre-landing coverage audit; seam=none.
  it("refuses lists past MAX_LIST and sketches past MAX_ENTITIES", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    const rev = ops.getState().revision;
    const pts = (n: number) => Array.from({ length: n }, (_, i) => [i, i % 2] as [number, number]);
    expect(refused(ops.sketch.line({ points: pts(MAX_LIST + 1) }, meta(ops, "too long a list")), "BadParams").what).toContain(`at most ${MAX_LIST} items`);
    expect(refused(ops.sketch.line({ points: pts(MAX_ENTITIES / 2 + 1) }, meta(ops, "too many entities")), "BadParams").what).toContain(`at most ${MAX_ENTITIES} entities`);
    expect(ops.getState().revision).toBe(rev);
  });

  // Value: protects=a rectangle with a circle inside extrudes as a plate with a hole; a {curves} pick extrudes the
  // disc alone; construction curves bound nothing; fails_when=holes are dropped, the island is fused into the plate by
  // a pick, or construction curves make profiles; why_new=profiles of more than one loop were refused before; seam=none.
  it("finds holes and islands, and a pick extrudes one profile", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [60, 40] }, meta(ops, "plate")));
    must(ops.sketch.circleCenter({ center: [30, 20], diameter: 12 }, meta(ops, "hole")));
    must(ops.sketch.line({ points: [[5, 5], [55, 35]], construction: true }, meta(ops, "a construction diagonal")));
    const v = view(ops);
    expect(v.profiles.map((p) => p.curves.slice().sort())).toEqual([["l1", "l2", "l3", "l4"], ["c1"]]);
    expect(v.profiles[0]!.holes).toHaveLength(1);
    must(ops.sketch.finish({}, meta(ops, "done")));
    const plate = must(ops.solid.extrude({ distance: 10, profiles: [0], name: "Plate" }, meta(ops, "the plate with its hole")));
    expect(plate.faces!.map((f) => f.role)).toContain("side:c1");
    expectClose(body(ops, "Plate").volume_mm3, (60 * 40 - Math.PI * 36) * 10, 1e-6);
    must(ops.solid.extrude({ distance: 3, profiles: [{ curves: ["c1"] }], name: "Plug" }, meta(ops, "just the disc")));
    expectClose(body(ops, "Plug").volume_mm3, Math.PI * 36 * 3, 1e-6);
    // A hole made of lines is traced the other way round from its outline, as a circle hole is turned.
    const frame = new PilotCadOps(kernel, solver);
    sketchOn(frame);
    must(frame.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [30, 20] }, meta(frame, "outside")));
    must(frame.sketch.rectangleTwoPoint({ p0: [10, 5], p1: [20, 15] }, meta(frame, "window")));
    must(frame.sketch.finish({}, meta(frame, "done")));
    must(frame.solid.extrude({ distance: 2, profiles: [0], name: "Frame" }, meta(frame, "a frame")));
    expectClose(body(frame).volume_mm3, (600 - 100) * 2, 1e-6);
    refused(ops.solid.extrude({ distance: 3, profiles: [] }, meta(ops, "no profiles")), "BadParams");
  });

  // Value: protects=a three-point arc closes a D-shaped profile with a line, and its wall gets the arc's role; the
  // arc's edge midpoint lies on the edge so a fillet finds it; fails_when=arcs are drawn as chords, the through point
  // is ignored, or edge midpoints use bounding-box centres; why_new=arcs are new; seam=none.
  it("closes a D shape with a three-point arc and fillets its curved edge", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.line({ points: [[-10, 0], [10, 0]] }, meta(ops, "flat side")));
    const arc = must(ops.sketch.arcThreePoint({ start: "l1.end", end: "l1.start", through: [0, 10] }, meta(ops, "the round side")));
    expect(arc.created!.curves).toEqual(["a1"]);
    expect(arc.created!.points).toEqual(["a1.center"]); // both ends are l1's
    must(ops.sketch.finish({}, meta(ops, "done")));
    const d = must(ops.solid.extrude({ distance: 4, name: "D" }, meta(ops, "thickness")));
    expectClose(body(ops).volume_mm3, ((Math.PI * 100) / 2) * 4, 1e-6);
    const top = d.edges!.find((e) => e.role === "side:a1|top")!;
    expect(top).toBeDefined();
    const f = must(ops.solid.fillet({ edges: [{ step: d.feature, role: top.role }], radius: 1 }, meta(ops, "soften the curved top edge")));
    expect(f.evaluation.status).toBe("ok");
  });

  // Value: protects=the snapped point forms the line tool sends: "mid:<line>" adds a midpoint-constrained point and
  // "on:<curve>:x,y" a point kept on the curve, whose x and y stay within the modelling range, a bound that applies to
  // points only (a body may be named "on:shelf"); fails_when=either is parsed as an id, a huge x,y reaches the solver,
  // or a body name starting with "on:" is refused as a malformed snap; why_new=the UI's snapping (the name row:
  // 2026-10-25 Red Team); seam=none.
  it("takes mid: and on: snapped points", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.line({ points: [[0, 0], [40, 0]] }, meta(ops, "base")));
    must(ops.sketch.circleCenter({ center: [20, 30], radius: 10 }, meta(ops, "circle")));
    const l = must(ops.sketch.line({ points: ["mid:l1", "on:c1:20,10"] }, meta(ops, "from the middle to the circle")));
    const v = view(ops);
    const kinds = v.constraints.filter((c) => l.created!.constraints.includes(c.id)).map((c) => c.kind.kind);
    expect(kinds).toEqual(["midpoint", "point_on_curve"]);
    expectClose(pos(ops, l.created!.points[0]!), [20, 0], 1e-9);
    expectClose(pos(ops, l.created!.points[1]!), [20, 20], 1e-9);
    // The coordinates inside an on: point are bounded like any number (they skipped the range check, being a string).
    for (const q of ["on:c1:1e308,0", "on:c1:2e6,0"]) expect(refused(ops.sketch.line({ points: ["l1.end", q] }, meta(ops, `to ${q}`)), "BadParams").what).toContain("on:<curve>:x,y");
    const named = new PilotCadOps(kernel, solver);
    sketchOn(named);
    must(named.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 10] }, meta(named, "outline")));
    must(named.sketch.finish({}, meta(named, "done")));
    must(named.solid.extrude({ distance: 5, name: "on:shelf" }, meta(named, "a plate named like a snap")));
    expect(named.getState().bodies.map((b) => b.name)).toEqual(["on:shelf"]);
  });

  // Value: protects=upstream #2166 (ported at e94900933daf): a three-point arc whose through point names a point (an
  // id, or a snapped midpoint) holds that point on the arc with a point-on-curve constraint the step creates, so the arc
  // follows when a dimension moves it, drawn either way round; coordinates attach to nothing, and a through point that
  // names nothing or lies on the chord refuses the step; fails_when=the through point is read as coordinates only (the
  // arc stays put when the height changes); why_new=solidcraft sync to e94900933daf; seam=none.
  it("keeps a three-point arc on a through point it names", () => {
    for (const [through, scale] of [["l2.end", 1], ["mid:l2", 2]] as const) {
      for (const reverse of [false, true]) {
        const ops = new PilotCadOps(kernel, solver);
        sketchOn(ops);
        must(ops.sketch.line({ points: [[-20, 0], [20, 0]] }, meta(ops, "base")));
        must(ops.sketch.constraintFix({ entity: "l1" }, meta(ops, "the base stays")));
        must(ops.sketch.line({ points: ["origin", [0, 10 * scale]], infer: true }, meta(ops, "height")));
        const dim = must(ops.sketch.dimension({ entities: ["l2"], value: 10 * scale }, meta(ops, "the height")));
        const [start, end] = reverse ? ["l1.end", "l1.start"] : ["l1.start", "l1.end"];
        const arc = must(ops.sketch.arcThreePoint({ start, end, through }, meta(ops, "the arc")));
        const a = arc.created!.curves[0]!;
        expect(view(ops).constraints.some((c) => arc.created!.constraints.includes(c.id) && c.kind.kind === "point_on_curve" && c.kind.curve === a)).toBe(true);
        must(ops.amend(dim.feature, { value: 15 * scale }, meta(ops, "taller")));
        const curve = view(ops).curves.find((c) => c.id === a)!;
        const centre = pos(ops, curve.type === "arc" ? curve.center : "");
        for (const q of [[-20, 0], [20, 0], [0, 15]] as const) expectClose(Math.hypot(q[0] - centre[0], q[1] - centre[1]), 125 / 6, 1e-6);
      }
    }
    const o = new PilotCadOps(kernel, solver);
    sketchOn(o);
    must(o.sketch.line({ points: ["origin", [0, 10]] }, meta(o, "height")));
    expect(must(o.sketch.arcThreePoint({ start: [-20, 0], end: [20, 0], through: [0, 10], connect: false }, meta(o, "free"))).created!.constraints).toEqual([]);
    refused(o.sketch.arcThreePoint({ start: [0, -10], end: [0, 20], through: "missing.end" }, meta(o, "no such point")), "BadParams");
    expect(refused(o.sketch.arcThreePoint({ start: [0, -10], end: [0, 20], through: "origin" }, meta(o, "on the chord")), "BadParams").what).toContain("collinear");
  });

  // Value: protects=upstream #3099 (ported at f79cbc216cf9): a centre circle whose `through` names a point (an id, or a
  // snapped midpoint) holds that point on the circle with a point-on-curve constraint the step creates, so the radius
  // follows when a dimension moves the point; through coordinates attach to nothing, and a through point that names
  // nothing refuses the step; fails_when=`through` is ignored (the radius stays 10 when the line grows to 30);
  // why_new=solidcraft sync to f79cbc216cf9; seam=none; no_claim=a radius that disagrees with the through point (the
  // solve compromises, as upstream's; the tool always sends the distance to it).
  it("keeps a centre circle on a through point it names", () => {
    for (const through of ["l1.end", "mid:l2"]) {
      const ops = new PilotCadOps(kernel, solver);
      sketchOn(ops);
      must(ops.sketch.line({ points: [[-10, 0], [10, 0]] }, meta(ops, "a diameter")));
      must(ops.sketch.line({ points: ["l1.end", [10, 20]] }, meta(ops, "a post on its end")));
      const len = must(ops.sketch.dimension({ entities: ["l1"], value: 20 }, meta(ops, "20 long")));
      const before = [...pos(ops, "l1.start"), ...pos(ops, "l1.end")];
      const radius = through === "l1.end" ? 10 : Math.hypot(10, 10); // the radius the tool sends: to the through point
      const c = must(ops.sketch.circleCenter({ center: "mid:l1", radius, through }, meta(ops, "a circle through its end")));
      expectClose([...pos(ops, "l1.start"), ...pos(ops, "l1.end")], before, 1e-9); // drawing it moves nothing
      const id = c.created!.curves[0]!;
      const on = view(ops).constraints.filter((k) => c.created!.constraints.includes(k.id) && k.kind.kind === "point_on_curve");
      expect(on.map((k) => k.kind)).toMatchObject([{ curve: id }]);
      must(ops.amend(len.feature, { value: 30 }, meta(ops, "30 long")));
      const r = (view(ops).curves.find((k) => k.id === id) as { r: number }).r;
      // Through l1.end the circle grows with the line; through the post's middle it reaches that point.
      const q = pos(ops, through === "l1.end" ? "l1.end" : (on[0]!.kind as { point: string }).point), o = pos(ops, "l1.start");
      expectClose(r, Math.hypot(q[0] - (o[0] + pos(ops, "l1.end")[0]) / 2, q[1] - (o[1] + pos(ops, "l1.end")[1]) / 2), 1e-6);
      if (through === "l1.end") expectClose(r, 15, 1e-6);
    }
    const o = new PilotCadOps(kernel, solver);
    sketchOn(o);
    expect(must(o.sketch.circleCenter({ center: [0, 0], radius: 5, through: [5, 0], connect: false }, meta(o, "through coordinates"))).created!.constraints).toEqual([]);
    refused(o.sketch.circleCenter({ center: [0, 0], radius: 5, through: "missing.end" }, meta(o, "no such point")), "BadParams");
    expect(refused(o.sketch.circleCenter({ center: [0, 0], radius: 5, through: 3 as unknown as string }, meta(o, "a number")), "BadParams").context["pointer"]).toBe("/through");
  });

  // Value: protects=an extrude without `profiles` builds every profile of the sketch into one body, the second
  // profile's caps numbered top#2/bottom#2 in position order so each role names one face; an index past the list, a
  // repeated index, more picks than profiles, or a pick that is neither an index nor exactly {curves: [ids]} (negative,
  // fractional, a string, null, an empty or malformed {curves}, another key) are refused with nothing appended (upstream
  // #5023, ported at 2741cd9a8b0b), and a {curves} pick that bounds no profile, or a second pick of one profile through
  // a {curves} pick, fails the step with its reason, cut short when the pick is long; an amend of `profiles` rebuilds
  // (the memo key includes them);
  // fails_when=the default takes only the first profile, the pieces are not fused, cap roles collide, a bad or repeated
  // pick builds something or lands as a failed step, a long pick comes back in full in the step's error, the memo hands
  // back the old body after the amend, or an amend moving the step to another sketch keeps picks that sketch does not
  // have; why_new=a single closed loop was the only extrudable sketch before (the pick shapes and the moved sketch:
  // 2026-10-25 testing and security review; the extra key and the long pick: its second pass); seam=none.
  it("extrudes every profile by default as one body and fails a pick that bounds none", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "a plate")));
    must(ops.sketch.rectangleTwoPoint({ p0: [50, 0], p1: [60, 10] }, meta(ops, "a tab beside it")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const both = must(ops.solid.extrude({ distance: 5, name: "Both" }, meta(ops, "every profile")));
    expect(both.faces!.map((f) => f.role).sort()).toEqual(["bottom", "bottom#2", "side:l1", "side:l2", "side:l3", "side:l4", "side:l5", "side:l6", "side:l7", "side:l8", "top", "top#2"]);
    const top2 = ops.displayBodies().find((b) => b.name === "Both")!.topology!.faces.find((f) => f.role === "top#2")!;
    expectClose(top2.center, [55, 5, 5], 1e-6); // the tab's cap: second in position order
    expectClose(body(ops, "Both").volume_mm3, (40 * 30 + 10 * 10) * 5, 1e-6);
    const rev = ops.getState().revision;
    expect(refused(ops.solid.extrude({ distance: 5, profiles: [2], name: "Past" }, meta(ops, "a third profile")), "BadParams").what).toContain("below 2");
    expect(refused(ops.solid.extrude({ distance: 5, profiles: [1, 1], name: "Again" }, meta(ops, "the tab twice")), "BadParams").what).toContain("profile 1 is listed twice");
    expect(refused(ops.solid.extrude({ distance: 5, profiles: [0, 1, { curves: ["l1", "l2", "l3", "l4"] }], name: "Many" }, meta(ops, "three picks of two")), "BadParams").what).toContain("at most 2 picks");
    const odd = [{ point: [1] }, { point: [1, "2"] }, { point: [1, 2, 3] }, { point: "1,2" }, { point: [1, 2], curves: ["l1"] }];
    for (const bad of [-1, 0.5, "0", null, {}, { curves: "l1" }, { curves: [] }, { curves: [1] }, { curves: ["l1", "l2", "l3", "l4"], extra: true }, ...odd]) {
      const r = refused(ops.solid.extrude({ distance: 5, profiles: [0, bad] as never, name: "Odd" }, meta(ops, "an odd pick")), "BadParams");
      expect([r.context["pointer"], r.what.includes("a profile index (0, 1, …), {curves: [curve ids]} or {point: [x, y]}")]).toEqual(["/profiles/1", true]);
    }
    expect(ops.getState().revision).toBe(rev);
    const none = must(ops.solid.extrude({ distance: 5, profiles: [{ curves: ["l1", "l2"] }], name: "None" }, meta(ops, "an open pick")));
    expect(none.evaluation.status).toBe("failed");
    expect(none.evaluation.error!.what).toContain("no profile is bounded by exactly l1,l2");
    // A long pick that bounds nothing is not repeated back in full, here or in every later answer's warnings.
    const long = Array.from({ length: 100 }, (_, i) => `c${i}`.padEnd(200, "x"));
    const huge = must(ops.solid.extrude({ distance: 5, profiles: [{ curves: long }], name: "Huge" }, meta(ops, "a long pick")));
    expect([huge.evaluation.status, huge.evaluation.error!.what.length < 600]).toEqual(["failed", true]);
    expect(huge.evaluation.error!.what).toContain("characters)");
    const twice = must(ops.solid.extrude({ distance: 5, profiles: [1, { curves: ["l5", "l6", "l7", "l8"] }], name: "Twice" }, meta(ops, "the tab, picked twice")));
    expect(twice.evaluation.status).toBe("failed");
    expect(twice.evaluation.error!.what).toContain("profiles[1] picks profile 1 again");
    const tab = must(ops.solid.extrude({ distance: 5, profiles: [1], name: "Tab" }, meta(ops, "the tab alone")));
    expectClose(body(ops, "Tab").volume_mm3, 10 * 10 * 5, 1e-6);
    must(ops.amend(tab.feature, { profiles: [0] }, meta(ops, "the plate instead")));
    expectClose(body(ops, "Tab").volume_mm3, 40 * 30 * 5, 1e-6);
    expect(refused(ops.amend(tab.feature, { profiles: [5] }, meta(ops, "a profile it does not have")), "BadParams").context["pointer"]).toBe("/profiles/0");
    // Moved to a sketch with one profile, a pick of the second is refused too: the picks are read against the new sketch.
    const second = must(ops.solid.extrude({ distance: 5, profiles: [1], name: "Second" }, meta(ops, "the tab again")));
    const lone = sketchOn(ops);
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 50], p1: [10, 60] }, meta(ops, "a lone square")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const before = ops.getState().revision;
    const moved = refused(ops.amend(second.feature, { sketch: lone.feature }, meta(ops, "onto the lone square")), "BadParams");
    expect([moved.context["pointer"], ops.getState().revision]).toEqual(["/profiles/0", before]);
  });

  // Value: protects=an extrude amend that sends its picks back unchanged, as indices or as the regions they recorded (Edit
  // Extrude sends those), lands after an earlier change left the sketch fewer profiles than it picked, while new picks
  // are still read against the sketch; fails_when=a distance edit in Edit Extrude is refused with "at most 1 picks" once
  // a region of its sketch is gone, or a changed pick the sketch lacks lands; why_new=2026-10-25 state-machine review
  // (reproduced by the ship QA); seam=none; no_claim=the extrude's own failure for the region that is gone (it fails as
  // before the amend).
  it("amends an extrude whose picks outlived a profile", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 10] }, meta(ops, "left")));
    const right = must(ops.sketch.rectangleTwoPoint({ p0: [30, 0], p1: [50, 10] }, meta(ops, "right")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const ex = must(ops.solid.extrude({ distance: 5, profiles: [0, 1] }, meta(ops, "both")));
    const regions = ops.foldedSteps().find((x) => x.stepId === ex.feature)!.picks!;
    must(ops.retract(right.feature, meta(ops, "drop the right one")));
    must(ops.amend(ex.feature, { distance: 8, profiles: [0, 1] }, meta(ops, "thicker, picks as they were")));
    must(ops.amend(ex.feature, { distance: 9, profiles: regions }, meta(ops, "thicker, as Edit Extrude sends it")));
    expect(ops.foldedSteps().find((x) => x.stepId === ex.feature)!.params["distance"]).toBe(9);
    const rev = ops.getState().revision;
    expect(refused(ops.amend(ex.feature, { profiles: [1] }, meta(ops, "the right one alone")), "BadParams").context["pointer"]).toBe("/profiles/0");
    expect(ops.getState().revision).toBe(rev);
  });

  // Value: protects=the amend rows the pick guard of 41fe1a4 changed, per kind of extrude: {curves} picks sent back
  // unchanged land after the sketch lost a profile (the step fails as before for the region that is gone) while a
  // changed, longer list is refused; a default extrude of a plate with holes, sent back as the regions it recorded (as
  // Edit Extrude does) after a hole was retracted, keeps the hole that is left; a default extrude moved to another sketch
  // is decided again there, and {curves} picks moved to a sketch with fewer profiles are refused; fails_when=any of these
  // amends is refused, lands with nothing checked where the picks changed, or builds the old regions; why_new=2026-10-25
  // state-machine review (second pass: untested cells around 41fe1a4); seam=none; no_claim=the UI dialog's own fields.
  it("amends each kind of extrude as Edit Extrude sends it", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 10] }, meta(ops, "left")));
    const right = must(ops.sketch.rectangleTwoPoint({ p0: [30, 0], p1: [50, 10] }, meta(ops, "right")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const picks = [{ curves: ["l1", "l2", "l3", "l4"] }, { curves: ["l5", "l6", "l7", "l8"] }];
    const ex = must(ops.solid.extrude({ distance: 5, profiles: picks }, meta(ops, "both, as {curves}")));
    must(ops.retract(right.feature, meta(ops, "drop the right one")));
    const a = must(ops.amend(ex.feature, { distance: 8, profiles: picks }, meta(ops, "thicker, picks as they were")));
    expect([a.evaluation.status, ops.foldedSteps().find((x) => x.stepId === ex.feature)!.params["distance"]]).toEqual(["failed", 8]);
    const rev = ops.getState().revision;
    refused(ops.amend(ex.feature, { profiles: [...picks, { curves: ["l1", "l2"] }] }, meta(ops, "a changed list, too long")), "BadParams");
    expect(ops.getState().revision).toBe(rev);

    const holes = new PilotCadOps(kernel, solver);
    sketchOn(holes);
    must(holes.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [60, 40] }, meta(holes, "a plate")));
    const hole = must(holes.sketch.circleCenter({ center: [15, 20], radius: 5 }, meta(holes, "a hole")));
    must(holes.sketch.circleCenter({ center: [40, 20], radius: 5 }, meta(holes, "another hole")));
    must(holes.sketch.finish({}, meta(holes, "done")));
    const plate = must(holes.solid.extrude({ distance: 5, name: "P" }, meta(holes, "the plate")));
    const regions = holes.foldedSteps().find((x) => x.stepId === plate.feature)!.picks!;
    must(holes.retract(hole.feature, meta(holes, "one hole fewer")));
    must(holes.amend(plate.feature, { distance: 6, extent: null, direction: null, profiles: regions }, meta(holes, "thicker, from Edit Extrude")));
    expectClose(body(holes, "P").volume_mm3, (60 * 40 - 25 * Math.PI) * 6, 1e-6);

    // Moved to another sketch: a default is decided again there; {curves} picks are read against it.
    const moved = new PilotCadOps(kernel, solver);
    sketchOn(moved);
    must(moved.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 10] }, meta(moved, "left")));
    must(moved.sketch.rectangleTwoPoint({ p0: [30, 0], p1: [50, 10] }, meta(moved, "right")));
    must(moved.sketch.finish({}, meta(moved, "done")));
    const both = must(moved.solid.extrude({ distance: 5, name: "Both" }, meta(moved, "every profile")));
    const curved = must(moved.solid.extrude({ distance: 5, profiles: picks, name: "Curved" }, meta(moved, "both, as {curves}")));
    const square = sketchOn(moved);
    must(moved.sketch.rectangleTwoPoint({ p0: [0, 50], p1: [10, 60] }, meta(moved, "a square")));
    must(moved.sketch.finish({}, meta(moved, "done")));
    must(moved.amend(both.feature, { sketch: square.feature }, meta(moved, "onto the square")));
    expectClose(body(moved, "Both").volume_mm3, 10 * 10 * 5, 1e-6);
    const at = moved.getState().revision;
    expect(refused(moved.amend(curved.feature, { sketch: square.feature }, meta(moved, "two picks onto one profile")), "BadParams").what).toContain("at most 1 picks");
    expect(moved.getState().revision).toBe(at);
  });

  // Value: protects=upstream #5172 (ported at 2741cd9a8b0b): an extrude without `profiles` treats a loop inside an outline
  // as its hole and a loop inside that hole as material again, records the regions it took as {curves} picks (so a later
  // change to the sketch does not re-read them), and still takes every profile where nothing is nested, or with an
  // explicit "all"; fails_when=circles drawn in a plate fill its holes again, the island inside a hole is dropped, the
  // default is decided anew on every replay, or "all" stops meaning every profile; why_new=solidcraft sync to
  // 2741cd9a8b0b; seam=none; no_claim=two regions bounded by the same curves (upstream then takes them all too).
  it("extrudes nested loops as holes by default, and every profile with all", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [60, 40] }, meta(ops, "a plate")));
    must(ops.sketch.circleCenter({ center: [15, 20], radius: 5 }, meta(ops, "a bolt hole")));
    must(ops.sketch.circleCenter({ center: [40, 20], radius: 10 }, meta(ops, "a bigger hole")));
    must(ops.sketch.circleCenter({ center: [40, 20], radius: 4 }, meta(ops, "a boss inside it")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const plate = must(ops.solid.extrude({ distance: 5, name: "Plate" }, meta(ops, "the plate")));
    expectClose(body(ops, "Plate").volume_mm3, (60 * 40 - 25 * Math.PI - 100 * Math.PI + 16 * Math.PI) * 5, 1e-6);
    // The default records its rule ("nested"), not the regions, so it runs again on the sketch as it stands (Edit Sketch).
    expect(ops.foldedSteps().find((x) => x.stepId === plate.feature)!.picks).toBeUndefined();
    const all = must(ops.solid.extrude({ distance: 5, profiles: "all", name: "Solid" }, meta(ops, "every profile, holes filled")));
    expectClose(body(ops, "Solid").volume_mm3, 60 * 40 * 5, 1e-6);
    expect(ops.foldedSteps().find((x) => x.stepId === all.feature)!.picks).toBeUndefined();
    // An amend back to the default decides it again; one of distance only keeps what it recorded.
    must(ops.amend(all.feature, { profiles: null }, meta(ops, "the default after all")));
    expectClose(body(ops, "Solid").volume_mm3, body(ops, "Plate").volume_mm3!, 1e-6);
    must(ops.amend(plate.feature, { distance: 10 }, meta(ops, "thicker")));
    expectClose(body(ops, "Plate").volume_mm3, (60 * 40 - 109 * Math.PI) * 10, 1e-6);
    // Separate outlines, nothing nested: every profile, nothing recorded.
    const apart = new PilotCadOps(kernel, solver);
    sketchOn(apart);
    must(apart.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 10] }, meta(apart, "one")));
    must(apart.sketch.circleCenter({ center: [40, 5], radius: 5 }, meta(apart, "another beside it")));
    must(apart.sketch.finish({}, meta(apart, "done")));
    const both = must(apart.solid.extrude({ distance: 2 }, meta(apart, "both")));
    expectClose(body(apart).volume_mm3, (200 + 25 * Math.PI) * 2, 1e-6);
    expect(apart.foldedSteps().find((x) => x.stepId === both.feature)!.picks).toBeUndefined();
  });

  // Value: protects=a clockwise centre-point arc (negative sweep) started on an existing point keeps that point as
  // `<arc>.start` and names its new end `<arc>.end`, and a chord closes it into the minor segment, whose extrude has
  // the analytic volume; fails_when=addArcReversed swaps the ends, resolvePoint ignores `reversed` (a1.start would
  // name the new end), or the profile or the kernel takes the arc counter-clockwise (the 270° major segment, ten times
  // the volume); why_new=reversed arcs are new and no oracle case draws one; seam=none; no_claim=clockwise three-point
  // arcs (stored the same way, not exercised here).
  it("keeps a clockwise arc's start where it was drawn and extrudes its minor segment", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.line({ points: [[0, -10], [10, 0]] }, meta(ops, "the chord")));
    const arc = must(ops.sketch.arcCenterPoint({ center: [0, 0], start: "l1.end", sweep: -90 }, meta(ops, "a quarter turn clockwise")));
    // The start is l1.end's point; the end, drawn on l1.start, merged into it (upstream #20489). A reversed arc keeps its
    // `start` role in its `end` field.
    expect(arc.created!.points).toEqual(["a1.center"]);
    expect(view(ops).curves.find((c) => c.id === "a1")).toMatchObject({ reversed: true, start: "l1.start", end: "l1.end" });
    expectClose(pos(ops, "l1.start"), [0, -10], 1e-9);
    const on = must(ops.sketch.line({ points: ["a1.start", [20, 0]] }, meta(ops, "on from the arc's start")));
    expect(view(ops).curves.find((c) => c.id === on.created!.curves[0])).toMatchObject({ start: "l1.end" });
    must(ops.sketch.finish({}, meta(ops, "done")));
    const seg = must(ops.solid.extrude({ distance: 2, name: "Segment" }, meta(ops, "2 thick")));
    expect(seg.faces!.map((f) => f.role).sort()).toEqual(["bottom", "side:a1", "side:l1", "top"]); // the dangling line bounds nothing
    expectClose(body(ops).volume_mm3, (25 * Math.PI - 50) * 2, 1e-6);
  });

  // Value: protects=upstream #4691 (ported at 2741cd9a8b0b): sketch.point takes the snaps a line's end takes, so a point
  // put on a line's midpoint or on a curve is held there by its constraint and follows the curve, also where it lands
  // exactly on another point; model snaps and plain point ids are refused with nothing appended; fails_when=the snap is
  // read as bare coordinates (the point stays behind when the line moves), a snapped point is tied to whatever it lands
  // on, or a model snap lands; why_new=solidcraft sync to 2741cd9a8b0b (the landing row: 2026-10-25 testing review);
  // seam=none; no_claim=upstream's vertex and on_edge snaps (they need sketch.project).
  it("holds a point snapped to a midpoint or onto a curve", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.line({ points: [[0, 0], [20, 0]] }, meta(ops, "a rail from the origin")));
    const mid = must(ops.sketch.point({ point: "mid:l1" }, meta(ops, "a point at its middle")));
    const q = mid.created!.points[0]!;
    expect(view(ops).constraints.filter((c) => mid.created!.constraints.includes(c.id)).map((c) => c.kind)).toEqual([{ kind: "midpoint", point: q, curve: "l1" }]);
    const on = must(ops.sketch.point({ point: "on:l1:5,3" }, meta(ops, "a point on it")));
    const r = on.created!.points[0]!;
    expectClose(pos(ops, r), [5, 0], 1e-9);
    expect(view(ops).constraints.filter((c) => on.created!.constraints.includes(c.id)).map((c) => c.kind)).toEqual([{ kind: "point_on_curve", point: r, curve: "l1" }]);
    // Landing exactly on the rail's end, the snapped point is still its own point, tied to nothing but the rail.
    const end = must(ops.sketch.point({ point: "on:l1:20,0" }, meta(ops, "a point on its end")));
    const e = end.created!.points[0]!;
    expect([e === "l1.end", view(ops).constraints.filter((c) => end.created!.constraints.includes(c.id)).map((c) => c.kind)]).toEqual([false, [{ kind: "point_on_curve", point: e, curve: "l1" }]]);
    must(ops.sketch.dimension({ entities: ["l1"], value: 40 }, meta(ops, "a longer rail")));
    expectClose(pos(ops, q), [20, 0], 1e-6); // still in the middle
    expect(pos(ops, r)[1]).toBeCloseTo(0, 6); // still on the rail
    const rev = ops.getState().revision;
    for (const point of ["vertex:1,2,3", { vertex: [1, 2, 3] }, "l1.end", "mid:"]) {
      expect(refused(ops.sketch.point({ point } as unknown as { point: string }, meta(ops, `a ${JSON.stringify(point)} snap`)), "BadParams").what, JSON.stringify(point)).toMatch(/point|line/);
    }
    expect(ops.getState().revision).toBe(rev);
  });
});

describe("constraints and dimensions", () => {
  // Value: protects=upstream apply_in_order: the first-picked line stays and the second turns; a constraint that
  // over-constrains is refused with nothing appended; a redundant geometric one is kept; fails_when=the hold order is
  // ignored, a conflict lands as a failed step, or redundancy refuses; why_new=strict edits are new; seam=none.
  it("moves the second pick, refuses a conflict and keeps a redundant constraint", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.line({ points: [[0, 0], [40, 0]] }, meta(ops, "a")));
    must(ops.sketch.line({ points: [[0, 10], [30, 25]] }, meta(ops, "b")));
    must(ops.sketch.constraintParallel({ a: "l1", b: "l2" }, meta(ops, "b follows a")));
    expectClose(pos(ops, "l1.end"), [40, 0], 1e-9); // the first pick stayed
    const [s, e] = [pos(ops, "l2.start"), pos(ops, "l2.end")];
    expectClose(e[1] - s[1], 0, 1e-9);
    must(ops.sketch.constraintHorizontalVertical({ line: "l1" }, meta(ops, "a is level")));
    const kept = must(ops.sketch.constraintHorizontalVertical({ line: "l2", mode: "horizontal" }, meta(ops, "b is level too")));
    expect(kept.evaluation.sketch!.redundant).toContain(kept.created!.constraints[0]);
    const rev = ops.getState().revision;
    const no = refused(ops.sketch.constraintPerpendicular({ a: "l1", b: "l2" }, meta(ops, "and square to it")), "BadParams");
    expect(no.what).toContain("over-constrain");
    expect(ops.getState().revision).toBe(rev);
  });

  // Value: protects=upstream apply_in_order's keep_size: the entity a constraint moves first keeps its size (a line its
  // length, a circle its radius) and only resizes when it must, and a point the two share may slide so the first pick
  // still stays (a line tangent to an arc it ends on, whose centre is pinned); fails_when=the moved line stretches or
  // shrinks (parallel turned 33.5 mm into 30 mm, a tangent line its 11.2 mm), the circle grows instead of moving, the
  // first-picked line moves because the shared end was held, Equal compromises (27 mm each, a 10 x 10 square) once
  // the resize try is gone, the shared-end tries drop the line's length, the second order loses its mover, or a replay
  // or a re-decided amend forgets it (adoptIds); why_new=/ship review (QA ISSUE-001: solveEdit had only the
  // plain holds); seam=none; no_claim=a mover upstream finds locked (fully determined): NuoCAD tries the hold anyway.
  it("moves the second pick keeping its size and lets a shared end slide", () => {
    const len = (o: PilotCadOps, l: string) => {
      const c = view(o).curves.find((x) => x.id === l) as { start: string; end: string };
      const [a, b] = [pos(o, c.start), pos(o, c.end)];
      return Math.hypot(b[0] - a[0], b[1] - a[1]);
    };
    const par = new PilotCadOps(kernel, solver);
    sketchOn(par);
    must(par.sketch.line({ points: [[0, 0], [40, 0]], connect: false }, meta(par, "a")));
    must(par.sketch.line({ points: [[0, 10], [30, 25]], connect: false }, meta(par, "b")));
    must(par.sketch.constraintParallel({ a: "l1", b: "l2" }, meta(par, "b follows a")));
    expectClose(len(par, "l2"), Math.hypot(30, 15), 1e-6);
    const circ = new PilotCadOps(kernel, solver);
    sketchOn(circ);
    must(circ.sketch.line({ points: [[0, 0], [40, 0]], connect: false }, meta(circ, "a floor")));
    const c = must(circ.sketch.circleCenter({ center: [20, 10], radius: 5, connect: false }, meta(circ, "a disc above it"))).created!.curves[0]!;
    must(circ.sketch.constraintTangent({ a: "l1", b: c }, meta(circ, "resting on it")));
    expectClose((view(circ).curves.find((x) => x.id === c) as { r: number }).r, 5, 1e-6);
    expectClose(pos(circ, `${c}.center`)[1], 5, 1e-6);
    // When the mover cannot keep its size (Equal), it resizes with the first pick still held, before a shared end is let go.
    const eq = new PilotCadOps(kernel, solver);
    sketchOn(eq);
    must(eq.sketch.line({ points: [[0, 0], [40, 0]], connect: false }, meta(eq, "40 mm")));
    must(eq.sketch.line({ points: [[0, 20], [20, 25]], connect: false }, meta(eq, "about 20.6 mm")));
    must(eq.sketch.constraintEqual({ a: "l1", b: "l2" }, meta(eq, "as long")));
    expectClose([...pos(eq, "l1.start"), ...pos(eq, "l1.end")], [0, 0, 40, 0], 1e-9);
    expectClose(len(eq, "l2"), 40, 1e-6);
    const box = new PilotCadOps(kernel, solver);
    sketchOn(box);
    must(box.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 10] }, meta(box, "20 x 10")));
    const sides = view(box).curves.filter((x) => x.type === "line").map((x) => x.id);
    const [w, h] = [sides.find((id) => Math.abs(len(box, id) - 20) < 1e-9)!, sides.find((id) => Math.abs(len(box, id) - 10) < 1e-9)!];
    must(box.sketch.constraintEqual({ a: w, b: h }, meta(box, "a square")));
    expectClose([len(box, w), len(box, h)], [20, 20], 1e-6);
    // A line mover keeps its length while the shared end slides (try 3), or resizes once that fails too (try 4).
    const t3 = new PilotCadOps(kernel, solver);
    sketchOn(t3);
    must(t3.sketch.line({ points: [[0, 0], [10, 0]] }, meta(t3, "a")));
    must(t3.sketch.line({ points: ["l1.end", [20, 5]] }, meta(t3, "b from a's end")));
    must(t3.sketch.constraintFix({ entity: "l2.end" }, meta(t3, "b's far end pinned")));
    must(t3.sketch.constraintPerpendicular({ a: "l1", b: "l2" }, meta(t3, "square")));
    expectClose(len(t3, "l2"), Math.hypot(10, 5), 1e-6);
    expectClose(pos(t3, "l1.start"), [0, 0], 1e-9);
    const t4 = new PilotCadOps(kernel, solver);
    sketchOn(t4);
    must(t4.sketch.arcCenterPoint({ center: [0, 0], start: [10, 0], sweep: 90 }, meta(t4, "a quarter arc")));
    must(t4.sketch.constraintFix({ entity: "a1.center" }, meta(t4, "its centre pinned")));
    must(t4.sketch.line({ points: ["a1.start", [20, 5]] }, meta(t4, "a line from its start")));
    const far = (view(t4).curves.find((x) => x.id === "l1") as { end: string }).end;
    must(t4.sketch.constraintFix({ entity: far }, meta(t4, "its far end pinned")));
    must(t4.sketch.constraintTangent({ a: "a1", b: "l1" }, meta(t4, "tangent")));
    expectClose(pos(t4, "a1.end"), [0, 10], 1e-9);
    expectClose(len(t4, "l1"), Math.sqrt(325), 1e-6);
    // The second pick pinned: the first order fails, so the second pick stays and the first moves keeping its size, or
    // resizes for Equal.
    const hs = new PilotCadOps(kernel, solver);
    sketchOn(hs);
    must(hs.sketch.line({ points: [[0, 10], [30, 25]], connect: false }, meta(hs, "a")));
    must(hs.sketch.line({ points: [[0, 0], [40, 0]], connect: false }, meta(hs, "b")));
    must(hs.sketch.constraintFix({ entity: "l2" }, meta(hs, "b pinned")));
    must(hs.sketch.constraintParallel({ a: "l1", b: "l2" }, meta(hs, "a follows b")));
    expectClose([...pos(hs, "l2.start"), ...pos(hs, "l2.end")], [0, 0, 40, 0], 1e-9);
    expectClose(len(hs, "l1"), Math.hypot(30, 15), 1e-6);
    const he = new PilotCadOps(kernel, solver);
    sketchOn(he);
    must(he.sketch.line({ points: [[0, 20], [20, 25]], connect: false }, meta(he, "a")));
    must(he.sketch.line({ points: [[0, 0], [40, 0]], connect: false }, meta(he, "b")));
    must(he.sketch.constraintFix({ entity: "l2" }, meta(he, "b pinned")));
    must(he.sketch.constraintEqual({ a: "l1", b: "l2" }, meta(he, "as long")));
    expectClose(len(he, "l1"), 40, 1e-6);
    // Replayed from its record after the first pick's step is amended, and re-decided when the step itself is amended
    // onto another line: the moved line keeps its size either way.
    const rp = new PilotCadOps(kernel, solver);
    sketchOn(rp);
    const ra = must(rp.sketch.line({ points: [[0, 0], [40, 0]], connect: false }, meta(rp, "a")));
    must(rp.sketch.line({ points: [[0, 10], [30, 25]], connect: false }, meta(rp, "b")));
    must(rp.sketch.line({ points: [[0, 40], [20, 55]], connect: false }, meta(rp, "c")));
    const rpar = must(rp.sketch.constraintParallel({ a: "l1", b: "l2" }, meta(rp, "b follows a")));
    must(rp.amend(ra.feature, { points: [[0, 0], [40, 10]] }, meta(rp, "a tilted")));
    expectClose(len(rp, "l2"), Math.hypot(30, 15), 1e-6);
    must(rp.amend(rpar.feature, { a: "l1", b: "l3" }, meta(rp, "c follows a instead")));
    expectClose(len(rp, "l3"), 25, 1e-6);
    for (const lineFirst of [false, true]) {
      const o = new PilotCadOps(kernel, solver);
      sketchOn(o);
      must(o.sketch.arcCenterPoint({ center: [0, 0], start: [10, 0], sweep: 90 }, meta(o, "a quarter arc")));
      must(o.sketch.constraintFix({ entity: "a1.center" }, meta(o, "its centre pinned")));
      must(o.sketch.line({ points: ["a1.start", [20, 5]] }, meta(o, "a line from its start")));
      must(o.sketch.constraintTangent(lineFirst ? { a: "l1", b: "a1" } : { a: "a1", b: "l1" }, meta(o, "tangent")));
      const l = view(o).curves.find((x) => x.id === "l1") as { start: string; end: string };
      if (lineFirst) expectClose(pos(o, l.end), [20, 5], 1e-9); // the line stays: the shared end slid along the arc
      else {
        expectClose(len(o, "l1"), Math.hypot(10, 5), 1e-6); // the line turned about the shared end, its length kept
        expectClose(pos(o, l.start), [10, 0], 1e-9);
      }
      // Tangent at the shared end: the line is square to the radius there.
      const [s, e, ctr] = [pos(o, l.start), pos(o, l.end), pos(o, "a1.center")];
      expectClose((e[0] - s[0]) * (s[0] - ctr[0]) + (e[1] - s[1]) * (s[1] - ctr[1]), 0, 1e-6);
    }
  });

  // Value: protects=a recorded constraint whose held points an earlier amend re-pointed (a line now starting on another
  // line's end, so its own `<curve>.start` is never minted) holds the points its curves have now and lands, and a
  // refused constraint the sketch cannot meet stops once the hold-alone try fails and one plain solve shows the
  // conflict, while a resizing constraint (Equal, circle Coincident: their kept-size try fails by design) costs no
  // plain solve, and a mover with no size tries each distinct hold once; fails_when=the stale id reaches the solver (the
  // step fails as "the solver aborted: no sketch point l2.start" and is never memoised), the refusal runs every hold try
  // (five here), every resizing constraint pays a fourth solve, or a point mover solves the same hold twice;
  // why_new=/ship review (Red Team, performance; the resizing counts and the repeated tries from the 2026-10-25
  // performance reviews);
  // seam=a counting wrapper around the solver; no_claim=a refusal the solver meets by collapsing a line (every try
  // still runs, as upstream's: holds are what avoid collapse).
  it("holds the points a re-pointed curve has now, and refuses a conflict after one plain solve", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.line({ points: [[0, 0], [10, 0]] }, meta(ops, "l1")));
    const l2 = must(ops.sketch.line({ points: [[0, 20], [20, 25]] }, meta(ops, "l2")));
    const par = must(ops.sketch.constraintParallel({ a: "l2", b: "l1" }, meta(ops, "l1 follows l2")));
    must(ops.amend(l2.feature, { points: ["l1.end", [20, 25]] }, meta(ops, "l2 starts at l1's end")));
    const st = ops.getState().steps.find((x) => x.stepId === par.feature)!;
    expect([st.status, st.error ?? null]).toEqual(["ok", null]);
    let solves = 0;
    const counting = { ...solver, solve: (m: Parameters<typeof solver.solve>[0], o?: Parameters<typeof solver.solve>[1]) => (solves++, solver.solve(m, o)) };
    const o = new PilotCadOps(kernel, counting);
    sketchOn(o);
    must(o.sketch.line({ points: [[0, 0], [40, 0]], connect: false }, meta(o, "a")));
    must(o.sketch.line({ points: [[0, 10], [30, 25]], connect: false }, meta(o, "b")));
    must(o.sketch.constraintFix({ entities: ["l1", "l2"] }, meta(o, "both pinned")));
    solves = 0;
    expect(refused(o.sketch.constraintParallel({ a: "l1", b: "l2" }, meta(o, "parallel")), "BadParams").what).toContain("over-constrain");
    // The kept-size try, the hold-alone try and the plain solve that shows the conflict; then what is in the way is looked
    // for, by one solve of the whole and one without each of the four constraints that hold the lines' ends.
    expect(solves).toBe(3 + 1 + 4);
    // Equal resizes the second line: its kept-size try fails, the hold-alone try solves, and the ordinary solve follows.
    must(o.sketch.line({ points: [[0, 40], [10, 40]], connect: false }, meta(o, "c")));
    must(o.sketch.line({ points: [[0, 50], [20, 50]], connect: false }, meta(o, "d")));
    solves = 0;
    must(o.sketch.constraintEqual({ a: "l3", b: "l4" }, meta(o, "equal")));
    expect(solves).toBe(3);
    // So does Coincident on two circles (the second's radius is the size its first try keeps).
    must(o.sketch.circleCenter({ center: [60, 0], radius: 5, connect: false }, meta(o, "a circle")));
    must(o.sketch.circleCenter({ center: [80, 10], radius: 8, connect: false }, meta(o, "another")));
    solves = 0;
    must(o.sketch.constraintCoincident({ a: "c1", b: "c2" }, meta(o, "the second on the first")));
    expect(solves).toBe(3);
    // A mover with no size (a point, an arc) makes each kept-size try the plain one: each distinct try runs once.
    expect(holdTries({ points: ["a"], radii: [], mover: { points: ["b"], radii: [], lines: [] } })).toEqual([{ points: ["a"], radii: [], keep: [], sized: false }]);
    expect(holdTries({ points: ["a", "c"], radii: [], mover: { points: ["c", "d"], radii: [], lines: [] } }).map((t) => t.points)).toEqual([["a", "c"], ["a"]]);
    expect(holdTries({ points: ["a"], radii: [], mover: { points: ["b"], radii: ["k"], lines: [] } }).map((t) => [t.radii, t.sized])).toEqual([[["k"], true], [[], false]]);
    // A circle sharing its centre with the hold: the shared-point tries keep its radius, the fourth equals the third.
    expect(holdTries({ points: ["a", "c"], radii: [], mover: { points: ["c"], radii: ["k"], lines: [] } }).map((t) => [t.points, t.radii, t.sized])).toEqual([[["a", "c"], ["k"], true], [["a", "c"], [], false], [["a"], ["k"], true]]);
    expect(holdTries({ points: ["a"], radii: ["r"] })).toEqual([{ points: ["a"], radii: ["r"], keep: [], sized: false }]); // an older record: the hold alone
    // Lines and a circle (a rectangle and a circle selected): upstream's two tries, no lengths-only try in between.
    expect(holdTries({ points: ["a"], radii: [], mover: { points: ["b"], radii: ["k"], lines: ["l"] } }).map((t) => [t.radii, t.keep])).toEqual([[["k"], ["l"]], [[], []]]);
    // An ellipse (under lines and radii) with a circle: the try between keeps the lengths and the circle's radius, and
    // lets the ellipse's radius across go.
    expect(holdTries({ points: ["a"], radii: [], mover: { points: ["b"], radii: ["e", "k"], lines: ["e"] } }).map((t) => [t.radii, t.keep])).toEqual([[["e", "k"], ["e"]], [["k"], ["e"]], [[], []]]);
  });

  // Value: protects=Horizontal/Vertical on two points aligns them along the axis they are nearer (the second moves),
  // and every earlier sketch edit is a memo hit on the next replay; fails_when=the points form is read as a line, the
  // first pick moves, or edits re-solve on every replay; why_new=pre-landing coverage audit; seam=none.
  it("aligns two points and hits the memo for earlier edits", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.point({ point: [10, 2] }, meta(ops, "a")));
    must(ops.sketch.point({ point: [30, 5] }, meta(ops, "b")));
    const hv = must(ops.sketch.constraintHorizontalVertical({ points: ["p1", "p2"] }, meta(ops, "level with a")));
    expect(view(ops).constraints.find((c) => c.id === hv.created!.constraints[0])!.kind).toEqual({ kind: "horizontal_points", a: "p1", b: "p2" });
    expectClose(pos(ops, "p1"), [10, 2], 1e-9);
    expectClose(pos(ops, "p2"), [30, 2], 1e-9);
    must(ops.sketch.constraintHorizontalVertical({ points: ["p1", "origin"], mode: "vertical" }, meta(ops, "a above the origin")));
    expect(pos(ops, "p1")[0]).toBeCloseTo(0, 9);
    must(ops.sketch.point({ point: [50, 50] }, meta(ops, "any edit replays")));
    expect(ops.getState().steps.filter((x) => x.command.startsWith("sketch.") && x.command !== "sketch.create").slice(0, -1).map((x) => x.memoHit)).toEqual([true, true, true, true]);
  });

  // Value: protects=a solver throw while editing: a strict edit (a constraint) is refused naming the abort with nothing
  // appended, a geometry edit lands where it was drawn with a failed report, and once the solver works the next replay
  // solves it (an abort is never cached); fails_when=the throw escapes, a constraint lands unsolved, or the failed report
  // sticks; why_new=pre-landing coverage audit; seam=a throwing SketchSolver; no_claim=a real crash of the solver.
  it("refuses a strict edit and keeps drawn geometry when the solver throws", () => {
    let broken = true;
    const flaky = { solve: (m: Parameters<typeof solver.solve>[0], o?: Parameters<typeof solver.solve>[1]) => {
      if (broken) throw new Error("solver aborted");
      return solver.solve(m, o);
    } };
    const ops = new PilotCadOps(kernel, flaky);
    sketchOn(ops);
    const rect = must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 10] }, meta(ops, "drawn while the solver throws")));
    expect(rect.evaluation.status).toBe("ok");
    expect(rect.evaluation.sketch!.status).toBe("failed");
    expectClose(pos(ops, "p3"), [20, 10], 1e-9);
    const rev = ops.getState().revision;
    expect(refused(ops.sketch.constraintEqual({ a: "l1", b: "l2" }, meta(ops, "a square")), "BadParams").what).toContain("solver aborted");
    expect(ops.getState().revision).toBe(rev);
    broken = false;
    must(ops.sketch.point({ point: [40, 40] }, meta(ops, "any edit replays")));
    expect(view(ops).report.status).toBe("ok");
  });

  // Value: protects=upstream scaled_for_first_dimension's range guards (in_range, radius_in_range): a first dimension
  // whose scale would carry a point or a circle's radius past the modelling range (1e6 mm) applies unscaled and distorts
  // what it measures, as a later dimension does, and the sketch builders hold a radius to the same bound (a nearly
  // straight three-point arc is refused); fails_when=the sketch scales out of range and the step lands ok, failing only
  // an extrude after it ("must lie within ±10000000 mm"), or an arc 62 km across lands; why_new=2026-10-25 Red Team
  // (reproduced by the ship QA; the radius bound: the second and third review passes); seam=none.
  it("does not scale a first dimension out of the modelling range", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.line({ points: [[0, 0], [1, 0], [1, 400], [0, 400]], closed: true }, meta(ops, "a thin outline")));
    must(ops.sketch.dimension({ entities: ["l1"], value: 1e6, scale_sketch: true }, meta(ops, "a kilometre wide")));
    const far = Math.max(...view(ops).points.map((p) => Math.max(Math.abs(p.pos[0]), Math.abs(p.pos[1]))));
    expect(far).toBeLessThanOrEqual(MODEL_RANGE_MM * (1 + 1e-9)); // scaled ×1e6, the top would sit at 4e8 mm
    const [a, b] = [pos(ops, "l1.start"), pos(ops, "l1.end")];
    expectClose(Math.hypot(b[0] - a[0], b[1] - a[1]), 1e6, 1e-6);
    // Only the radius would leave its range (2e7 mm): the points stay within 1e6 mm either way.
    const disc = new PilotCadOps(kernel, solver);
    sketchOn(disc);
    must(disc.sketch.line({ points: [[0, 0], [1, 0]] }, meta(disc, "a stub")));
    must(disc.sketch.circleCenter({ center: [1, 0], radius: 20 }, meta(disc, "a disc on its end")));
    must(disc.sketch.dimension({ entities: ["l1"], value: 1e6, scale_sketch: true }, meta(disc, "a kilometre long")));
    expectClose((view(disc).curves.find((c) => c.id === "c1") as { r: number }).r, 20, 1e-9);
    expectClose(pos(disc, "l1.end"), [1e6, 0], 1e-6);
    // The builders hold radii to the same bound (upstream radius_in_range): a three-point arc 62 km across is refused.
    const wide = new PilotCadOps(kernel, solver);
    sketchOn(wide);
    refused(wide.sketch.arcThreePoint({ start: [0, 0], through: [5e5, 2000], end: [1e6, 0] }, meta(wide, "a nearly straight arc")), "BadParams");
  });

  // Value: protects=the first length dimension of an unsized sketch scales the whole sketch (#1365), later ones
  // distort; a dimension the sketch already determines is refused (with cause "determined") unless if_redundant:
  // "driven", and one it determines with another value is refused either way; an amend of the value replays;
  // fails_when=scaling is skipped or applied twice, redundancy goes undetected, a conflict lands as a driven dimension,
  // or amends do not re-solve; why_new=the dimension tool sends scale_sketch and if_redundant; seam=none.
  it("scales on the first dimension, refuses a determined one and replays an amended value", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 10] }, meta(ops, "outline")));
    const w = must(ops.sketch.dimension({ entities: ["l1"], value: 60, scale_sketch: true }, meta(ops, "60 wide")));
    expectClose(pos(ops, "p3"), [60, 30], 1e-9); // scaled ×3 about the origin, so the height came along
    const h = must(ops.sketch.dimension({ entities: ["l2"], value: 40, scale_sketch: true }, meta(ops, "40 tall")));
    expectClose(pos(ops, "p3"), [60, 40], 1e-9); // the second dimension only moves what it measures
    expect(h.evaluation.sketch!.dof).toBe(0);
    const determined = refused(ops.sketch.dimension({ entities: ["l3"] }, meta(ops, "the top too")), "BadParams");
    expect(determined.what).toContain("driven");
    expect(determined.context["cause"]).toBe("determined"); // what the Dimension tool acts on, not the wording
    // Determined with another value: a conflict, refused even with if_redundant: "driven" (upstream sketch.rs).
    expect(refused(ops.sketch.dimension({ entities: ["l3"], value: 50, if_redundant: "driven" }, meta(ops, "the top at 50")), "BadParams").what).toContain("over-constrain");
    const ref = must(ops.sketch.dimension({ entities: ["l3"], if_redundant: "driven" }, meta(ops, "the top, for reference")));
    expect(view(ops).constraints.find((c) => c.id === ref.created!.dimensions[0])!.driven).toBe(true);
    must(ops.amend(w.feature, { value: 70 }, meta(ops, "wider")));
    expectClose(pos(ops, "p3"), [70, 40], 1e-9);
    const driven = view(ops).constraints.find((c) => c.id === ref.created!.dimensions[0])!.kind as { kind: string; value: number };
    expect(driven.kind).toBe("length");
    expectClose(driven.value, 70, 1e-9); // the reference follows the amended width
  });

  // Value: protects=a value edit changes only that dimension, as upstream's parameter edit: an amend of `value` keeps
  // what the step recorded when it landed (the factor the first dimension scaled the sketch by, the angle it reads), so
  // the sketch is not rescaled from the new value and the angle does not swing to the other reading; an amend that
  // removes the value, stops scaling or changes the entities places the dimension afresh; reading on a length is
  // refused; fails_when=the edit rescales everything (l2 follows l1 to 40, QA ISSUE-002), an edited 30° angle set to
  // 100° opens to 80°, or a dimension placed afresh keeps a stale factor; why_new=pre-landing QA and review pass 2,
  // recorded decisions since (TODOS P1); seam=none.
  it("edits a dimension's value without rescaling the sketch or flipping its angle", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [10, 10] }, meta(ops, "a square")));
    const d = must(ops.sketch.dimension({ entities: ["l1"], value: 20, scale_sketch: true }, meta(ops, "20 wide")));
    const scaled = ops.getState().steps.find((x) => x.stepId === d.feature)!.sketch!.scaled;
    expect(scaled).toBe(2);
    expectClose(pos(ops, "p3"), [20, 20], 1e-9);
    must(ops.amend(d.feature, { value: 40 }, meta(ops, "40 wide")));
    expectClose(pos(ops, "p3"), [40, 20], 1e-9);
    expect(ops.foldedSteps().find((x) => x.stepId === d.feature)!.params).toEqual({ entities: ["l1"], value: 40, scale_sketch: true, sketch: ops.getState().steps[0]!.stepId });
    // Back to the measured value: placed afresh, the dimension measures the drawn square and scales nothing.
    must(ops.amend(d.feature, { value: null }, meta(ops, "the measured width")));
    expectClose(pos(ops, "p3"), [10, 10], 1e-9);
    // A value amend that stops scaling is placed afresh too.
    must(ops.amend(d.feature, { value: 12, scale_sketch: null }, meta(ops, "12 wide, no scaling")));
    expectClose(pos(ops, "p3"), [12, 10], 1e-9);
    expect(refused(ops.sketch.dimension({ entities: ["l2"], value: 20, reading: "direct" }, meta(ops, "a reading on a length")), "BadParams").what).toContain("angle");

    const o = new PilotCadOps(kernel, solver);
    sketchOn(o);
    must(o.sketch.line({ points: [[0, 0], [30, 0]] }, meta(o, "base")));
    must(o.sketch.line({ points: ["l1.start", [20, 20]] }, meta(o, "45° up")));
    const ang = must(o.sketch.dimension({ entities: ["l1", "l2"], value: 30 }, meta(o, "30°")));
    must(o.amend(ang.feature, { value: 100 }, meta(o, "100°")));
    const [s0, b, t] = [pos(o, "l1.start"), pos(o, "l1.end"), pos(o, "l2.end")];
    const [u, w] = [[b[0] - s0[0], b[1] - s0[1]], [t[0] - s0[0], t[1] - s0[1]]] as const;
    expectClose((Math.acos((u[0] * w[0] + u[1] * w[1]) / (Math.hypot(...u) * Math.hypot(...w))) * 180) / Math.PI, 100, 1e-6);
    // An angle turned into a length is placed afresh: it measures the new entity, not the old angle.
    const fresh = new PilotCadOps(kernel, solver);
    sketchOn(fresh);
    must(fresh.sketch.line({ points: [[0, 0], [30, 0]] }, meta(fresh, "base")));
    must(fresh.sketch.line({ points: ["l1.start", [20, 20]] }, meta(fresh, "45° up")));
    const a30 = must(fresh.sketch.dimension({ entities: ["l1", "l2"], value: 30 }, meta(fresh, "30°")));
    must(fresh.amend(a30.feature, { entities: ["l1"], value: 12 }, meta(fresh, "the base 12 long instead")));
    expectClose(Math.hypot(pos(fresh, "l1.end")[0] - pos(fresh, "l1.start")[0], pos(fresh, "l1.end")[1] - pos(fresh, "l1.start")[1]), 12, 1e-6);
    // A scaling first dimension moved to another entity is placed afresh: the sketch scales to it.
    const moved = new PilotCadOps(kernel, solver);
    sketchOn(moved);
    must(moved.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 10] }, meta(moved, "outline")));
    const w40 = must(moved.sketch.dimension({ entities: ["l1"], value: 40, scale_sketch: true }, meta(moved, "40 wide")));
    must(moved.amend(w40.feature, { entities: ["l2"], value: 30 }, meta(moved, "30 tall instead")));
    expectClose(pos(moved, "p3"), [60, 30], 1e-9);
    // An amend that turns the angle into a length is placed afresh as a length.
    must(o.amend(ang.feature, { entities: ["l1"], value: 12 }, meta(o, "the base 12 long instead")));
    expectClose(Math.hypot(pos(o, "l1.end")[0] - pos(o, "l1.start")[0], pos(o, "l1.end")[1] - pos(o, "l1.start")[1]), 12, 1e-6);
  });

  // Value: protects=diameter/radius, point-to-line distance and the angle between lines, each placed by entity kind;
  // equal and concentric on circles; fails_when=type inference picks the wrong kind; why_new=the dimension tool infers
  // types from picks; seam=none.
  it("infers dimension types from the picked entities", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.circleCenter({ center: [10, 10], radius: 5 }, meta(ops, "a")));
    must(ops.sketch.circleCenter({ center: [12, 9], radius: 2 }, meta(ops, "b")));
    const d = must(ops.sketch.dimension({ entities: ["c1"], value: 16 }, meta(ops, "Ø16")));
    expect(view(ops).constraints.find((c) => c.id === d.created!.dimensions[0])!.kind).toMatchObject({ kind: "diameter", value: 16 });
    must(ops.sketch.constraintConcentric({ a: "c1", b: "c2" }, meta(ops, "share a centre")));
    expectClose(pos(ops, "c2.center"), pos(ops, "c1.center"), 1e-9);
    must(ops.sketch.constraintEqual({ a: "c1", b: "c2" }, meta(ops, "same size")));
    expect((view(ops).curves.find((c) => c.id === "c2") as { r: number }).r).toBeCloseTo(8, 9);
    must(ops.sketch.line({ points: [[0, 0], [30, 0]] }, meta(ops, "base")));
    must(ops.sketch.line({ points: ["l1.start", [20, 20]] }, meta(ops, "slant")));
    const ang = must(ops.sketch.dimension({ entities: ["l1", "l2"], value: 30 }, meta(ops, "30°")));
    expect(view(ops).constraints.find((c) => c.id === ang.created!.dimensions[0])!.kind).toMatchObject({ kind: "angle" });
    // Both lines may turn (the solver moves the sketch as little as it can): the angle between them is what holds.
    const [b0, b1, s0, s1] = [pos(ops, "l1.start"), pos(ops, "l1.end"), pos(ops, "l1.start"), pos(ops, "l2.end")]; // l2 starts at l1.start
    expectClose(((Math.atan2(s1[1] - s0[1], s1[0] - s0[0]) - Math.atan2(b1[1] - b0[1], b1[0] - b0[0])) * 180) / Math.PI, 30, 1e-6);
    const pl = must(ops.sketch.dimension({ entities: ["c1.center", "l1"], value: 25 }, meta(ops, "centre 25 above the base")));
    expect(view(ops).constraints.find((c) => c.id === pl.created!.dimensions[0])!.kind).toMatchObject({ kind: "point_line_distance" });
    const [q, l0, l1] = [pos(ops, "c1.center"), pos(ops, "l1.start"), pos(ops, "l1.end")];
    expectClose(Math.abs((l1[0] - l0[0]) * (q[1] - l0[1]) - (l1[1] - l0[1]) * (q[0] - l0[0])) / Math.hypot(l1[0] - l0[0], l1[1] - l0[1]), 25, 1e-6);
  });

  // Value: protects=Tangent between a line and a circle or an arc that share no end holds the line at the radius from
  // the centre, whichever is picked first; fails_when=the solver loses its order swap (a circle or an arc picked
  // first throws in the solver, so the edit is refused) or maps the pair to the wrong primitive; why_new=only
  // tangency at a shared end (the slot's angle_via_point) and inferred tangency were exercised; seam=none;
  // no_claim=tangency between two circles or a circle and an arc (tangent_cc, tangent_ca: not exercised).
  it("holds a line tangent to a circle or an arc it does not touch, in either pick order", () => {
    for (const [round, picks] of [["circle", ["l1", "c1"]], ["circle", ["c1", "l1"]], ["arc", ["a1", "l1"]]] as const) {
      const ops = new PilotCadOps(kernel, solver);
      sketchOn(ops);
      if (round === "circle") must(ops.sketch.circleCenter({ center: [10, 10], radius: 5 }, meta(ops, "a circle")));
      else must(ops.sketch.arcCenterPoint({ center: [10, 10], start: [15, 10], sweep: 180 }, meta(ops, "a half circle")));
      must(ops.sketch.line({ points: [[0, 20], [30, 22]] }, meta(ops, "a line above it")));
      const t = must(ops.sketch.constraintTangent({ a: picks[0], b: picks[1] }, meta(ops, `${picks[0]} tangent to ${picks[1]}`)));
      expect(view(ops).constraints.find((c) => c.id === t.created!.constraints[0])!.kind).toEqual({ kind: "tangent", a: picks[0], b: picks[1] });
      const id = round === "circle" ? "c1" : "a1";
      const [a, b, q] = [pos(ops, "l1.start"), pos(ops, "l1.end"), pos(ops, `${id}.center`)];
      const s = round === "arc" ? pos(ops, "a1.start") : null;
      const r = s ? Math.hypot(s[0] - q[0], s[1] - q[1]) : (view(ops).curves.find((c) => c.id === id) as { r: number }).r;
      const d = Math.abs((b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0])) / Math.hypot(b[0] - a[0], b[1] - a[1]);
      expectClose(d, r, 1e-6);
    }
  });

  // Value: protects=fix holds a point where it is, unfix releases it, and the dof report follows; midpoint and
  // collinear apply; fails_when=fix toggling leaves constraints behind; why_new=the CONSTRAINTS panel; seam=none.
  it("fixes, unfixes, and applies midpoint and collinear", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.line({ points: [[5, 5], [25, 5]] }, meta(ops, "a")));
    const before = must(ops.sketch.constraintFix({ entity: "l1" }, meta(ops, "pin it"))).evaluation.sketch!.dof;
    expect(before).toBe(0);
    expect(must(ops.sketch.constraintFix({ entity: "l1" }, meta(ops, "release it"))).evaluation.sketch!.dof).toBe(4);
    must(ops.sketch.point({ point: [3, 9] }, meta(ops, "a point")));
    must(ops.sketch.constraintMidpoint({ point: "p1", line: "l1" }, meta(ops, "in the middle")));
    expectClose(pos(ops, "p1"), [(pos(ops, "l1.start")[0] + pos(ops, "l1.end")[0]) / 2, (pos(ops, "l1.start")[1] + pos(ops, "l1.end")[1]) / 2], 1e-9);
    must(ops.sketch.line({ points: [[30, 8], [40, 9]] }, meta(ops, "b")));
    must(ops.sketch.constraintCollinear({ a: "l1", b: "l2" }, meta(ops, "on a's line")));
    const [a0, a1] = [pos(ops, "l1.start"), pos(ops, "l1.end")], b1 = pos(ops, "l2.end");
    expectClose((a1[0] - a0[0]) * (b1[1] - a0[1]) - (a1[1] - a0[1]) * (b1[0] - a0[0]), 0, 1e-6);
  });

  // Value: protects=the forms of sketch.constraint.coincident: two lines become collinear with the first line held
  // (upstream 935fe72f8, #18281: no endpoint is joined), a curve then a point or a point then a curve puts the point on the curve, and the same point twice, a
  // pair already tied or two lines already collinear (either order), a line with a circle, or an unknown point is refused
  // with nothing appended; fails_when=the line pair ties endpoints, leaves the second line off the first's line, or
  // moves the first line, point-on-curve is built as a point pair, or a duplicate lands;
  // why_new=the Coincident tool and preselection send all these picks, and repeating the two-line form on ends a
  // coincident already ties is refused like the point form (it added a duplicate); seam=none.
  it("makes two lines collinear, puts points on curves and refuses duplicates", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.line({ points: [[0, 0], [20, 0]] }, meta(ops, "a")));
    must(ops.sketch.line({ points: [[21, 1], [30, 15]] }, meta(ops, "b")));
    const kindOf = (r: OpResult) => view(ops).constraints.find((c) => c.id === r.created!.constraints[0])!.kind;
    const join = must(ops.sketch.constraintCoincident({ a: "l1", b: "l2" }, meta(ops, "the lines along one line")));
    expect(kindOf(join)).toEqual({ kind: "collinear", a: "l1", b: "l2" });
    expect(join.created!.constraints).toHaveLength(1); // no endpoint joined
    expectClose(pos(ops, "l1.start"), [0, 0], 1e-9); // the first line held
    expectClose(pos(ops, "l1.end"), [20, 0], 1e-9);
    for (const end of ["l2.start", "l2.end"]) expectClose(pos(ops, end)[1], 0, 1e-6); // the second on the first's line
    must(ops.sketch.circleCenter({ center: [10, 20], radius: 5 }, meta(ops, "a circle")));
    must(ops.sketch.point({ point: [3, 30] }, meta(ops, "a point")));
    for (const [a, b, point] of [["c1", "p1", "p1"], ["l2.end", "c1", "l2.end"]] as const) {
      const r = must(ops.sketch.constraintCoincident({ a, b }, meta(ops, `${point} on the circle`)));
      expect(kindOf(r)).toEqual({ kind: "point_on_curve", point, curve: "c1" });
      const [q, c] = [pos(ops, point), pos(ops, "c1.center")];
      expectClose(Math.hypot(q[0] - c[0], q[1] - c[1]), (view(ops).curves.find((x) => x.id === "c1") as { r: number }).r, 1e-9);
    }
    expect(refused(ops.sketch.constraintCoincident({ a: "l1.end", b: "l1.end" }, meta(ops, "a point to itself")), "BadParams").what).toContain("distinct");
    // Two curve ends merge into the older one (upstream #20489): no Coincident is left, and l2.start names l1.end.
    const joint = must(ops.sketch.constraintCoincident({ a: "l2.start", b: "l1.end" }, meta(ops, "join two ends")));
    expect(joint.merged).toBe("l1.end");
    expect(joint.created!.constraints).toEqual([]);
    expect(view(ops).curves.find((c) => c.id === "l2")).toMatchObject({ start: "l1.end" });
    expect(refused(ops.sketch.constraintCoincident({ a: "l2.start", b: "l1.end" }, meta(ops, "the joint again")), "BadParams").what).toContain("distinct");
    // A point on no curve gets the Coincident, and a second one is refused.
    must(ops.sketch.point({ point: [50, 50] }, meta(ops, "a lone point")));
    const lone = must(ops.sketch.constraintCoincident({ a: "p2", b: "l1.start" }, meta(ops, "onto the start")));
    expect(lone.merged).toBeUndefined();
    expect(kindOf(lone)).toEqual({ kind: "coincident", a: "p2", b: "l1.start" });
    const rev = ops.getState().revision;
    expect(refused(ops.sketch.constraintCoincident({ a: "l1.start", b: "p2" }, meta(ops, "the same again")), "BadParams").what).toContain("already coincident");
    expect(refused(ops.sketch.constraintCoincident({ a: "l2", b: "l1" }, meta(ops, "collinear again")), "BadParams").what).toContain("already collinear");
    expect(refused(ops.sketch.constraintCoincident({ a: "l1", b: "c1" }, meta(ops, "a line and a circle")), "BadParams").what).toContain("both be straight lines");
    expect(refused(ops.sketch.constraintCoincident({ a: "p9", b: "p1" }, meta(ops, "a point that is not there")), "BadParams").what).toContain("unknown sketch point p9");
    expect(ops.getState().revision).toBe(rev);
  });

  // Value: protects=upstream #2087 (ported at e94900933daf): horizontal/vertical takes {midpoint: <line>} for either point,
  // reusing the point a driving midpoint constraint already holds on that line (one a drawing made included) or placing
  // one with a midpoint constraint in the same step; two picks of one midpoint, a midpoint of a circle, a midpoint whose
  // reused point is the other pick (a point aligned with itself) and a malformed {midpoint} object (a non-string line,
  // another key; refused at /points) are refused with nothing appended; fails_when=a second midpoint point lands beside
  // an existing one, the alignment holds the line's end instead, or a self-alignment lands as a degenerate
  // horizontal_points(p, p); why_new=solidcraft sync to e94900933daf, the last two refusals added by the ship coverage
  // audit; seam=none; no_claim=the wording beyond the substrings checked.
  it("aligns a line's midpoint, reusing a midpoint point that is already there", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.line({ points: [[0, 0], [20, 4]] }, meta(ops, "a slant")));
    must(ops.sketch.circleCenter({ center: [3, 10], radius: 2 }, meta(ops, "a disc")));
    const v = must(ops.sketch.constraintHorizontalVertical({ points: [{ midpoint: "l1" }, "c1.center"], mode: "vertical" }, meta(ops, "the disc over the slant's middle")));
    expect(v.created!.points).toHaveLength(1);
    const mid = v.created!.points[0]!;
    const made = view(ops).constraints.filter((c) => v.created!.constraints.includes(c.id)).map((c) => c.kind);
    expect(made).toEqual([{ kind: "midpoint", point: mid, curve: "l1" }, { kind: "vertical_points", a: mid, b: "c1.center" }]);
    const [s0, s1] = [pos(ops, "l1.start"), pos(ops, "l1.end")];
    expectClose(pos(ops, mid), [(s0[0] + s1[0]) / 2, (s0[1] + s1[1]) / 2], 1e-9);
    expectClose(pos(ops, "c1.center")[0], pos(ops, mid)[0], 1e-9);
    // The same midpoint again: the point is reused.
    must(ops.sketch.line({ points: [[30, 0], [30, 8]] }, meta(ops, "a post")));
    expect(must(ops.sketch.constraintHorizontalVertical({ points: [{ midpoint: "l1" }, "l2.end"], mode: "horizontal" }, meta(ops, "the post's top level with it"))).created!.points).toEqual([]);
    // A midpoint a drawing made is reused too.
    const spoke = must(ops.sketch.line({ points: ["mid:l2", [45, 2]] }, meta(ops, "a spoke from the post's middle")));
    const hv = must(ops.sketch.constraintHorizontalVertical({ points: [{ midpoint: "l2" }, "l3.end"] }, meta(ops, "the spoke level")));
    expect(hv.created!.points).toEqual([]);
    expect(view(ops).constraints.find((c) => hv.created!.constraints.includes(c.id))!.kind).toEqual({ kind: "horizontal_points", a: spoke.created!.points[0], b: "l3.end" });
    expect(refused(ops.sketch.constraintHorizontalVertical({ points: [{ midpoint: "l1" }, { midpoint: "l1" }] }, meta(ops, "one midpoint twice")), "BadParams").what).toContain("distinct");
    expect(refused(ops.sketch.constraintHorizontalVertical({ points: [{ midpoint: "c1" }, "l2.end"] }, meta(ops, "a circle's midpoint")), "BadParams").what).toContain("needs a line");
    // The midpoint of l1 is `mid` already: aligning it with `mid` aligns one point with itself.
    const rev = ops.getState().revision;
    expect(refused(ops.sketch.constraintHorizontalVertical({ points: [{ midpoint: "l1" }, mid] }, meta(ops, "l1's middle with itself")), "BadParams").what).toContain("distinct points");
    for (const bad of [{ midpoint: 3 }, { midpoint: "l1", line: "l2" }]) {
      const no = refused(ops.sketch.constraintHorizontalVertical({ points: [bad as unknown as { midpoint: string }, "l2.end"] }, meta(ops, "a malformed midpoint pick")), "BadParams");
      expect(no.context["pointer"]).toBe("/points");
    }
    expect(ops.getState().revision).toBe(rev);
  });

  // Value: protects=upstream #3836 (ported at f79cbc216cf9): MidPoint takes `a` and `b` in pick order: a point and a line
  // either way round, the line staying and the point going to its middle (#5011, ported at 2741cd9a8b0b), or two lines
  // whose midpoints meet, through one point at the middle of both that reuses a midpoint either line already holds (the
  // first line stays); the same pair again, one line twice, a circle, an unknown id and a mix of point/line with a/b are
  // refused with nothing appended; fails_when=the pick order is ignored (the first line moves), a point picked first
  // turns the line about its far end instead of moving, a second midpoint point lands beside a held one, or two lines are
  // refused as before; why_new=solidcraft sync to f79cbc216cf9, the point-first row (/ship coverage audit, then upstream
  // #5011 at 2741cd9a8b0b) and the both-held row (the first line's midpoint is reused; /ship review); seam=none;
  // no_claim=the lengths in the third-line row (the base and the slant held on it move together there).
  it("centres a line on another's midpoint and takes a point and a line in pick order", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.line({ points: [[0, 0], [20, 0]], connect: false }, meta(ops, "a base")));
    must(ops.sketch.line({ points: [[5, 10], [35, 14]], connect: false }, meta(ops, "a slant above")));
    const ends = (l: string) => [...pos(ops, `${l}.start`), ...pos(ops, `${l}.end`)];
    const middle = (l: string) => {
      const [x0, y0, x1, y1] = ends(l) as [number, number, number, number];
      return [(x0 + x1) / 2, (y0 + y1) / 2];
    };
    const base = ends("l1");
    const two = must(ops.sketch.constraintMidpoint({ a: "l1", b: "l2" }, meta(ops, "the slant centred on the base")));
    expect(two.created!.points).toHaveLength(1);
    const q = two.created!.points[0]!;
    expect(view(ops).constraints.filter((c) => two.created!.constraints.includes(c.id)).map((c) => c.kind)).toEqual([
      { kind: "midpoint", point: q, curve: "l1" },
      { kind: "midpoint", point: q, curve: "l2" },
    ]);
    expectClose(ends("l1"), base, 1e-9); // the first pick stays
    expectClose(middle("l2"), [10, 0], 1e-6);
    const [s0, s1, s2, s3] = ends("l2") as [number, number, number, number];
    expectClose(Math.hypot(s2 - s0, s3 - s1), Math.hypot(30, 4), 1e-6); // and the slant keeps its length (keep_size)
    // A third line, picked first, joins through the point the base already holds: nothing new is placed, the third line
    // stays and the base moves (taking the slant centred on it along).
    must(ops.sketch.line({ points: [[50, 5], [60, 25]], connect: false }, meta(ops, "a third line")));
    const third = must(ops.sketch.constraintMidpoint({ a: "l3", b: "l1" }, meta(ops, "the base centred on the third")));
    expect(third.created!.points).toEqual([]);
    expect(view(ops).constraints.find((c) => third.created!.constraints.includes(c.id))!.kind).toEqual({ kind: "midpoint", point: q, curve: "l3" });
    expectClose(ends("l3"), [50, 5, 60, 25], 1e-9);
    for (const l of ["l1", "l2"]) expectClose(middle(l), [55, 15], 1e-6);
    // A point and a line, the line first: the point moves to the line's middle.
    must(ops.sketch.point({ point: [40, 40] }, meta(ops, "a loose point")));
    must(ops.sketch.line({ points: [[70, 0], [90, 0]], connect: false }, meta(ops, "a rail")));
    const rail = ends("l4");
    const pl = must(ops.sketch.constraintMidpoint({ a: "l4", b: "p1" }, meta(ops, "the point to the rail's middle")));
    expect(view(ops).constraints.find((c) => c.id === pl.created!.constraints[0])!.kind).toEqual({ kind: "midpoint", point: "p1", curve: "l4" });
    expectClose(ends("l4"), rail, 1e-9);
    expectClose(pos(ops, "p1"), [80, 0], 1e-6);
    // Both lines already hold a midpoint: the first line's is reused, nothing is minted and the first line stays.
    const both = new PilotCadOps(kernel, solver);
    sketchOn(both);
    must(both.sketch.line({ points: [[0, 0], [20, 0]], connect: false }, meta(both, "a base")));
    must(both.sketch.line({ points: [[5, 10], [35, 14]], connect: false }, meta(both, "a slant")));
    const pa = must(both.sketch.point({ point: [10, 0] }, meta(both, "the base's middle"))).created!.points[0]!;
    must(both.sketch.constraintMidpoint({ point: pa, line: "l1" }, meta(both, "held on the base")));
    const pb = must(both.sketch.point({ point: [20, 12] }, meta(both, "the slant's middle"))).created!.points[0]!;
    must(both.sketch.constraintMidpoint({ point: pb, line: "l2" }, meta(both, "held on the slant")));
    const baseBefore = [...pos(both, "l1.start"), ...pos(both, "l1.end")];
    const reuse = must(both.sketch.constraintMidpoint({ a: "l1", b: "l2" }, meta(both, "the slant centred on the base")));
    expect(reuse.created!.points).toEqual([]);
    expect(view(both).constraints.find((c) => c.id === reuse.created!.constraints[0])!.kind).toEqual({ kind: "midpoint", point: pa, curve: "l2" });
    expectClose([...pos(both, "l1.start"), ...pos(both, "l1.end")], baseBefore, 1e-9);
    // The point first (an end clicked, then the line it belongs in the middle of): the line still stays and the point
    // goes to its middle, rather than the line turning about its far end (upstream #5011).
    const post = must(ops.sketch.point({ point: [100, 30] }, meta(ops, "a post"))).created!.points[0]!;
    must(ops.sketch.line({ points: [[110, 0], [130, 0]], connect: false }, meta(ops, "a beam")));
    const pf = must(ops.sketch.constraintMidpoint({ a: post, b: "l5" }, meta(ops, "the post to the beam's middle")));
    expect(view(ops).constraints.find((c) => c.id === pf.created!.constraints[0])!.kind).toEqual({ kind: "midpoint", point: post, curve: "l5" });
    expectClose(ends("l5"), [110, 0, 130, 0], 1e-9);
    expectClose(pos(ops, post), [120, 0], 1e-6);
    // A point that cannot move (fixed): the line comes to it, keeping its length (keep_size).
    const pin = must(ops.sketch.point({ point: [150, 30] }, meta(ops, "a pin"))).created!.points[0]!;
    must(ops.sketch.constraintFix({ entity: pin }, meta(ops, "pinned")));
    must(ops.sketch.line({ points: [[160, 0], [180, 0]], connect: false }, meta(ops, "a second beam")));
    must(ops.sketch.constraintMidpoint({ a: pin, b: "l6" }, meta(ops, "the second beam's middle to the pin")));
    expectClose(pos(ops, pin), [150, 30], 1e-9);
    expectClose(middle("l6"), [150, 30], 1e-6);
    const [b0, b1, b2, b3] = ends("l6") as [number, number, number, number];
    expectClose(Math.hypot(b2 - b0, b3 - b1), 20, 1e-6);
    must(ops.sketch.circleCenter({ center: [0, 50], radius: 3 }, meta(ops, "a disc")));
    const rev = ops.getState().revision;
    expect(refused(ops.sketch.constraintMidpoint({ a: "l2", b: "l1" }, meta(ops, "the pair again")), "BadParams").what).toContain("already share their midpoint");
    expect(refused(ops.sketch.constraintMidpoint({ a: "l1", b: "l1" }, meta(ops, "one line twice")), "BadParams").what).toContain("two different lines");
    expect(refused(ops.sketch.constraintMidpoint({ a: "c1", b: "l1" }, meta(ops, "a circle")), "BadParams").what).toContain("a point and a line, or two lines");
    expect(refused(ops.sketch.constraintMidpoint({ a: "p9", b: "l1" }, meta(ops, "nothing")), "BadParams").what).toContain("unknown sketch point or curve p9");
    const mixed = refused(ops.sketch.constraintMidpoint({ point: "p1", line: "l1", a: "l1", b: "l2" } as unknown as { a: string; b: string }, meta(ops, "both forms")), "BadParams");
    expect(mixed.context["pointer"]).toBe("/a");
    expect(ops.getState().revision).toBe(rev);
  });

  // Value: protects=upstream auto_orientation and the angle reading: text past a slanted line's perpendiculars and
  // above it measures the horizontal distance, beside it the vertical one, between them the length; two parallel lines
  // take the distance between them; an angle value nearer the supplement of the drawn angle takes the flipped reading,
  // so the lines keep their opening rather than swinging round; fails_when=text_at stops choosing the type, parallel
  // lines are refused or read as an angle, or the supplement is dropped (the lines open to 120°); why_new=the
  // Dimension tool sends text_at and the typed value; seam=none; a parallel distance runs from the first line's start
  // to the second line, as upstream sketch.rs; a line angle out of range is refused in degrees, not as a length;
  // no_claim=angle sectors by text_at and line-to-circle distances (not ported).
  it("infers the type from the text position, parallel lines and the nearer angle reading", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    for (const y of [0, 40, 80]) must(ops.sketch.line({ points: [[0, y], [30, y + 10]] }, meta(ops, `a slant at ${y}`)));
    const kindOf = (o: PilotCadOps, r: OpResult) => view(o).constraints.find((c) => c.id === r.created!.dimensions[0])!.kind;
    expect(kindOf(ops, must(ops.sketch.dimension({ entities: ["l1"], text_at: [25, 40] }, meta(ops, "text above"))))).toMatchObject({ kind: "distance_x", value: 30 });
    expect(kindOf(ops, must(ops.sketch.dimension({ entities: ["l2.start", "l2.end"], text_at: [40, 45] }, meta(ops, "text beside"))))).toMatchObject({ kind: "distance_y", value: 10 });
    const along = kindOf(ops, must(ops.sketch.dimension({ entities: ["l3"], text_at: [15, 95] }, meta(ops, "text along"))));
    expect(along).toMatchObject({ kind: "length" });
    expectClose((along as { value: number }).value, Math.hypot(30, 10), 1e-9);
    must(ops.sketch.line({ points: [[0, 120], [30, 120]] }, meta(ops, "a rail")));
    must(ops.sketch.line({ points: [[0, 130], [30, 130]] }, meta(ops, "another rail")));
    const gap = kindOf(ops, must(ops.sketch.dimension({ entities: ["l4", "l5"], value: 12 }, meta(ops, "12 apart"))));
    expect(gap).toMatchObject({ kind: "point_line_distance", point: "l4.start", curve: "l5", value: 12 });
    const { point, curve } = gap as { point: string; curve: string };
    const [r0, r1, q] = [pos(ops, `${curve}.start`), pos(ops, `${curve}.end`), pos(ops, point)];
    expectClose(Math.abs((r1[0] - r0[0]) * (q[1] - r0[1]) - (r1[1] - r0[1]) * (q[0] - r0[0])) / Math.hypot(r1[0] - r0[0], r1[1] - r0[1]), 12, 1e-6);

    const o = new PilotCadOps(kernel, solver);
    sketchOn(o);
    must(o.sketch.line({ points: [[0, 0], [30, 0]] }, meta(o, "base")));
    must(o.sketch.line({ points: ["l1.start", [20, 20]] }, meta(o, "45° up")));
    const ang = must(o.sketch.dimension({ entities: ["l1", "l2"], value: 120 }, meta(o, "120° between them")));
    expect(kindOf(o, ang)).toMatchObject({ kind: "angle", flip: true });
    // The lines open to 60°: 120° is held as the supplement of the angle they were drawn at.
    const [s, b, t] = [pos(o, "l1.start"), pos(o, "l1.end"), pos(o, "l2.end")];
    const [u, w] = [[b[0] - s[0], b[1] - s[1]], [t[0] - s[0], t[1] - s[1]]] as const;
    expectClose((Math.acos((u[0] * w[0] + u[1] * w[1]) / (Math.hypot(...u) * Math.hypot(...w))) * 180) / Math.PI, 60, 1e-6);
    expect(refused(o.sketch.dimension({ entities: ["l1"], type: "angle", value: 400 }, meta(o, "a turn and more")), "BadParams").what).toContain("a line angle must lie between -360 and 360 degrees");
  });

  // Value: protects=upstream #2724 (ported at e94900933daf): two lines from one shared end measure the angle between
  // them, from that end towards their other ends (two radii 120° apart read 120°, not 60°), whichever way they were
  // drawn, and a value turns a corner's sides to it; fails_when=the acute reading of the directions comes back;
  // why_new=solidcraft sync to e94900933daf; seam=none; no_claim=text_at sectors (not ported: the shared end decides with
  // or without a text position).
  it("measures the angle between two lines from their shared end", () => {
    const angleAt = (o: readonly [number, number], p: readonly [number, number], q: readonly [number, number]) =>
      (Math.acos(((p[0] - o[0]) * (q[0] - o[0]) + (p[1] - o[1]) * (q[1] - o[1])) / (Math.hypot(p[0] - o[0], p[1] - o[1]) * Math.hypot(q[0] - o[0], q[1] - o[1]))) * 180) / Math.PI;
    for (const deg of [30, 60, 90, 120, 150]) {
      const far: [number, number] = [20 * Math.cos((deg * Math.PI) / 180), 20 * Math.sin((deg * Math.PI) / 180)];
      const shapes: [number, number][][][] = [[[[0, 0], [20, 0]], [[0, 0], far]], [[[0, 0], [20, 0]], [far, [0, 0]]], [[[20, 0], [0, 0], far]]];
      for (const lines of shapes) {
        const ops = new PilotCadOps(kernel, solver);
        sketchOn(ops);
        for (const points of lines) must(ops.sketch.line({ points, connect: false }, meta(ops, "a side")));
        const d = must(ops.sketch.dimension({ entities: ["l1", "l2"] }, meta(ops, "the angle")));
        const k = view(ops).constraints.find((c) => c.id === d.created!.dimensions[0])!.kind as { value: number };
        expectClose((k.value * 180) / Math.PI, deg, 1e-9);
      }
      const ops = new PilotCadOps(kernel, solver);
      sketchOn(ops);
      must(ops.sketch.line({ points: [[20, 0], [0, 0], far], connect: false }, meta(ops, "a corner")));
      must(ops.sketch.dimension({ entities: ["l1", "l2"], value: deg + 10 }, meta(ops, "ten degrees wider")));
      expectClose(angleAt(pos(ops, "l1.end"), pos(ops, "l1.start"), pos(ops, "l2.end")), deg + 10, 1e-6);
    }
  });

  // Value: protects=upstream #5038 (ported at 2741cd9a8b0b): Coincident on two circles or arcs lays the second on the
  // first (Concentric and Equal in one step, the first staying), the first moving onto the second when the second is
  // pinned and sized, adds only the half that is missing, and refuses a pair already lying on each other with nothing
  // appended; fails_when=two circles are refused as before, the first circle moves while the second is free, a pinned
  // second refuses the step or moves, both halves are added again, or a pair already on each other lands an empty step;
  // why_new=solidcraft sync to 2741cd9a8b0b (the pinned row: 2026-10-25 testing review); seam=none.
  it("lays a circle on another with Coincident", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.circleCenter({ center: [30, 30], radius: 5 }, meta(ops, "a circle")));
    must(ops.sketch.circleCenter({ center: [50, 40], radius: 8 }, meta(ops, "another")));
    const both = must(ops.sketch.constraintCoincident({ a: "c1", b: "c2" }, meta(ops, "the second on the first")));
    expect(view(ops).constraints.filter((c) => both.created!.constraints.includes(c.id)).map((c) => c.kind.kind)).toEqual(["concentric", "equal"]);
    const circle = (id: string) => view(ops).curves.find((c) => c.id === id) as { r: number };
    expectClose([...pos(ops, "c1.center"), circle("c1").r], [30, 30, 5], 1e-9);
    expectClose([...pos(ops, "c2.center"), circle("c2").r], [30, 30, 5], 1e-6);
    const rev = ops.getState().revision;
    expect(refused(ops.sketch.constraintCoincident({ a: "c2", b: "c1" }, meta(ops, "again")), "BadParams").what).toContain("already lie on each other");
    expect(ops.getState().revision).toBe(rev);
    // An arc already concentric with a circle gets only the Equal half.
    must(ops.sketch.arcCenterPoint({ center: [80, 30], start: [86, 30], sweep: 90 }, meta(ops, "an arc")));
    must(ops.sketch.circleCenter({ center: [70, 10], radius: 2 }, meta(ops, "a small circle")));
    must(ops.sketch.constraintConcentric({ a: "a1", b: "c3" }, meta(ops, "around it")));
    const half = must(ops.sketch.constraintCoincident({ a: "a1", b: "c3" }, meta(ops, "on it")));
    expect(view(ops).constraints.filter((c) => half.created!.constraints.includes(c.id)).map((c) => c.kind.kind)).toEqual(["equal"]);
    expectClose(circle("c3").r, 6, 1e-6);
    // The second pinned and sized: the first comes to it (the second hold, as upstream's apply_in_order).
    const pin = new PilotCadOps(kernel, solver);
    sketchOn(pin);
    must(pin.sketch.circleCenter({ center: [30, 30], radius: 5 }, meta(pin, "a circle")));
    must(pin.sketch.circleCenter({ center: [50, 40], radius: 8 }, meta(pin, "a fixed one")));
    must(pin.sketch.constraintFix({ entities: ["c2.center"] }, meta(pin, "pinned")));
    must(pin.sketch.dimension({ entities: ["c2"], value: 16 }, meta(pin, "16 across")));
    const fixedR = (view(pin).curves.find((c) => c.id === "c2") as { r: number }).r;
    must(pin.sketch.constraintCoincident({ a: "c1", b: "c2" }, meta(pin, "onto the fixed one")));
    const r = (id: string) => (view(pin).curves.find((c) => c.id === id) as { r: number }).r;
    expectClose([...pos(pin, "c2.center"), r("c2")], [50, 40, fixedR], 1e-9);
    expectClose([...pos(pin, "c1.center"), r("c1")], [50, 40, fixedR], 1e-6);
  });

  // Value: protects=upstream #4985 (ported at 2741cd9a8b0b): Equal over a list makes every curve equal to the first in one
  // step, skips a pair already equal, and keeps a dimensioned curve's size whatever its place in the list; a list mixed
  // with a and b, too short, naming one curve twice or mixing lines and circles is refused with nothing appended;
  // fails_when=only the first two are constrained, a pair is constrained twice, the dimensioned line resizes, or a bad
  // list lands; why_new=solidcraft sync to 2741cd9a8b0b; seam=none.
  it("makes a list of curves equal to the first in one step", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.line({ points: [[0, 10], [10, 10]], connect: false }, meta(ops, "short")));
    must(ops.sketch.line({ points: [[0, 20], [20, 20]], connect: false }, meta(ops, "middle")));
    must(ops.sketch.line({ points: [[0, 30], [30, 30]], connect: false }, meta(ops, "long")));
    must(ops.sketch.line({ points: [[0, 40], [15, 40]], connect: false }, meta(ops, "another")));
    must(ops.sketch.dimension({ entities: ["l2"], value: 20 }, meta(ops, "the middle one sized")));
    must(ops.sketch.constraintEqual({ a: "l1", b: "l4" }, meta(ops, "two already equal")));
    const rev = ops.getState().revision;
    const eq = must(ops.sketch.constraintEqual({ curves: ["l1", "l2", "l3", "l4"] }, meta(ops, "all alike")));
    expect(ops.getState().revision).toBe(rev + 1);
    expect(view(ops).constraints.filter((c) => eq.created!.constraints.includes(c.id)).map((c) => c.kind)).toEqual([
      { kind: "equal", a: "l1", b: "l2" },
      { kind: "equal", a: "l1", b: "l3" },
    ]);
    const len = (l: string) => {
      const [a, b] = [pos(ops, `${l}.start`), pos(ops, `${l}.end`)];
      return Math.hypot(b[0] - a[0], b[1] - a[1]);
    };
    for (const l of ["l1", "l2", "l3", "l4"]) expectClose(len(l), 20, 1e-6);
    must(ops.sketch.circleCenter({ center: [60, 60], radius: 3 }, meta(ops, "a circle")));
    const before = ops.getState().revision;
    expect(refused(ops.sketch.constraintEqual({ a: "l1", curves: ["l1", "l2"] } as unknown as { curves: string[] }, meta(ops, "both forms")), "BadParams").context["pointer"]).toBe("/a");
    expect(refused(ops.sketch.constraintEqual({ curves: ["l1"] }, meta(ops, "one curve")), "BadParams").context["pointer"]).toBe("/curves");
    expect(refused(ops.sketch.constraintEqual({ curves: ["l1", "l3", "l1"] }, meta(ops, "twice")), "BadParams").what).toContain("listed twice");
    expect(refused(ops.sketch.constraintEqual({ curves: ["l1", "c1"] }, meta(ops, "a line and a circle")), "BadParams").what).toContain("two lines or two circles");
    expect(ops.getState().revision).toBe(before);
  });

  // Value: protects=upstream #4872 (ported at 2741cd9a8b0b): a dimension takes a line's midpoint as "mid:<line>",
  // reusing the point a midpoint constraint already holds there, and two midpoints measure horizontally once the text is
  // above or below their box and vertically beside it (a diagonal that two plain points would measure along), the
  // distance between them with the text inside their box, and the axis an explicit type names wherever the text is
  // (upstream's midpoint_pair_orientation table); fails_when="mid:" is refused as before, a second midpoint point lands
  // beside the held one, two midpoints read the text as two points do, text inside the box picks an axis, or a typed
  // vertical reads the text as horizontal; why_new=solidcraft sync to 2741cd9a8b0b, the inside-box and explicit-type rows
  // (/ship coverage audit: dropping either guard in midpointOrientation passed the suite); seam=none.
  it("dimensions line midpoints", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.line({ points: [[0, 0], [20, 0]], connect: false }, meta(ops, "a base")));
    must(ops.sketch.line({ points: [[10, 10], [40, 30]], connect: false }, meta(ops, "a slant")));
    const h = must(ops.sketch.dimension({ entities: ["mid:l1", "mid:l2"], text_at: [17, 22], driven: true }, meta(ops, "across, text above")));
    expect(h.created!.points).toHaveLength(2);
    const k = (id: string) => view(ops).constraints.find((c) => c.id === id)!.kind as { kind: string; value: number };
    expect(k(h.created!.dimensions[0]!)).toMatchObject({ kind: "distance_x", value: 15 });
    const v = must(ops.sketch.dimension({ entities: ["mid:l1", "mid:l2"], text_at: [45, 10], driven: true }, meta(ops, "up, text beside")));
    expect(v.created!.points).toEqual([]); // both midpoints reused
    expect(k(v.created!.dimensions[0]!)).toMatchObject({ kind: "distance_y", value: 20 });
    // Two plain points at the same places, the same text: the distance between them (it lies across from them).
    expect(autoOrientation("auto", [10, 0], [25, 20], [17, 22])).toBe("distance");
    expect(midpointOrientation("auto", [10, 0], [25, 20], [17, 22])).toBe("horizontal");
    const pl = must(ops.sketch.dimension({ entities: ["mid:l2", "l1"], driven: true }, meta(ops, "the slant's middle above the base")));
    expect(k(pl.created!.dimensions[0]!)).toMatchObject({ kind: "point_line_distance", value: 20 });
    must(ops.sketch.circleCenter({ center: [60, 60], radius: 3 }, meta(ops, "a circle")));
    expect(refused(ops.sketch.dimension({ entities: ["mid:c1", "l1"] }, meta(ops, "a circle's middle")), "BadParams").what).toContain("needs a line");
    // Upstream's table (sketch_constraints_tests.rs midpoint_pair_orientation_uses_the_text_box_and_respects_explicit_types):
    // midpoints (10, 10) and (40, 30); the text above their box, beside it and inside it, then explicit types.
    const t = new PilotCadOps(kernel, solver);
    sketchOn(t);
    must(t.sketch.line({ points: [[0, 10], [20, 10]], infer: false }, meta(t, "a base")));
    must(t.sketch.line({ points: [[40, 20], [40, 40]], infer: false, connect: false }, meta(t, "a post")));
    const rows = [
      ["auto", [25, 33], "distance_x", 30],
      ["auto", [43, 20], "distance_y", 20],
      ["auto", [25, 20], "distance", Math.sqrt(1300)],
      ["distance", [25, 33], "distance", Math.sqrt(1300)],
      ["horizontal", [43, 20], "distance_x", 30],
      ["vertical", [25, 33], "distance_y", 20],
    ] as const;
    for (const [type, at, kind, value] of rows) {
      const d = must(t.sketch.dimension({ entities: ["mid:l1", "mid:l2"], type, text_at: [at[0], at[1]], driven: true }, meta(t, `${type}, text at ${at.join(", ")}`)));
      const c = view(t).constraints.find((x) => x.id === d.created!.dimensions[0])!.kind as { kind: string; value: number };
      expect([type, ...at, c.kind]).toEqual([type, ...at, kind]);
      expectClose(c.value, value, 1e-9);
    }
  });

  // Value: protects=upstream #3786 (ported at 2741cd9a8b0b): the first dimension scales the sketch only when its curves
  // are one drawing (joined by shared points or driving constraints, the origin a point too); a separate shape keeps its
  // size and place and the dimension sizes only its own, also when a reference (driven) dimension measures between the
  // shapes; shapes joined by a constraint on their curves (a parallel) scale together, and a line and a circle that
  // share only the origin scale together; fails_when=the second rectangle is resized and moved again, a reference
  // dimension joins the shapes, shapes joined by a constraint on points or on curves stop scaling together, or the origin
  // stops joining what is built on it; why_new=solidcraft sync to 2741cd9a8b0b, the reference-dimension and origin rows
  // (/ship coverage audit: dropping the driven skip in oneDrawing passed the suite), the curve row (2026-10-25 testing
  // review); seam=none.
  it("scales only a connected drawing on the first dimension", () => {
    const scaledBy = (o: PilotCadOps, r: OpResult) => o.getState().steps.find((x) => x.stepId === r.feature)!.sketch!.scaled;
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 10] }, meta(ops, "one")));
    const corners = must(ops.sketch.rectangleTwoPoint({ p0: [30, 10], p1: [45, 20] }, meta(ops, "another, apart"))).created!.points;
    const other = corners.flatMap((q) => [...pos(ops, q)]);
    const d = must(ops.sketch.dimension({ entities: ["l1"], value: 30, scale_sketch: true }, meta(ops, "30 wide")));
    expect(scaledBy(ops, d)).toBeUndefined();
    expectClose(corners.flatMap((q) => [...pos(ops, q)]), other, 1e-9);
    const joined = new PilotCadOps(kernel, solver);
    sketchOn(joined);
    const first = must(joined.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 10] }, meta(joined, "one"))).created!.points;
    const second = must(joined.sketch.rectangleTwoPoint({ p0: [30, 10], p1: [45, 20] }, meta(joined, "another"))).created!.points;
    must(joined.sketch.constraintHorizontalVertical({ points: [first.at(-1)!, second[0]!], mode: "horizontal" }, meta(joined, "tied by a constraint")));
    const j = must(joined.sketch.dimension({ entities: ["l1"], value: 40, scale_sketch: true }, meta(joined, "40 wide")));
    expect(scaledBy(joined, j)).toBe(2);
    // A constraint that names curves joins their points too.
    const lines = new PilotCadOps(kernel, solver);
    sketchOn(lines);
    must(lines.sketch.line({ points: [[0, 0], [20, 0]] }, meta(lines, "a base")));
    must(lines.sketch.line({ points: [[30, 10], [45, 25]], connect: false }, meta(lines, "a slant, apart")));
    must(lines.sketch.constraintParallel({ a: "l1", b: "l2" }, meta(lines, "tied by their directions")));
    const k = must(lines.sketch.dimension({ entities: ["l1"], value: 40, scale_sketch: true }, meta(lines, "40 long")));
    expect(scaledBy(lines, k)).toBe(2);
    // A reference dimension between the shapes holds nothing, so it does not make them one drawing (upstream unions over
    // driving constraints only).
    const ref = new PilotCadOps(kernel, solver);
    sketchOn(ref);
    const one = must(ref.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 10] }, meta(ref, "one"))).created!.points;
    const two = must(ref.sketch.rectangleTwoPoint({ p0: [30, 10], p1: [45, 20] }, meta(ref, "another, apart"))).created!.points;
    must(ref.sketch.dimension({ entities: [one.at(-1)!, two[0]!], driven: true }, meta(ref, "how far apart, for reference")));
    const apart = two.flatMap((q) => [...pos(ref, q)]);
    const r = must(ref.sketch.dimension({ entities: ["l1"], value: 30, scale_sketch: true }, meta(ref, "30 wide")));
    expect(scaledBy(ref, r)).toBeUndefined();
    expectClose(two.flatMap((q) => [...pos(ref, q)]), apart, 1e-9);
    // A line ending on the origin and a circle about it share only the origin: one drawing.
    const hub = new PilotCadOps(kernel, solver);
    sketchOn(hub);
    must(hub.sketch.line({ points: [[20, 0], "origin"] }, meta(hub, "a spoke ending on the origin")));
    must(hub.sketch.circleCenter({ center: "origin", radius: 5 }, meta(hub, "a hub about it")));
    const s = must(hub.sketch.dimension({ entities: ["l1"], value: 40, scale_sketch: true }, meta(hub, "40 long")));
    expect(scaledBy(hub, s)).toBe(2);
    expectClose((view(hub).curves.find((c) => c.id === "c1") as { r: number }).r, 10, 1e-9);
  });

  // Value: protects=upstream #11043 (3de9bfefc): the first dimension scales a drawing that nothing ties to the origin about
  // the middle of its points, so it keeps its place; one tied to the origin, or any with scale_about_origin, scales about
  // the origin; the step records that the rule picked the pivot, and replay runs the rule again on the sketch as it
  // stands (so a fresh replay rebuilds the same sketch, and a drawing an earlier amend moved, off the origin or from a
  // middle at the origin, still scales in place), while a decision recorded before the port (no pivot) replays about
  // the origin; and upstream #11438 (21c6faa4e): a lone circle's first
  // radius or diameter scales nothing, so its centre stays even with scale_about_origin, while a circle joined to a line
  // scales with it; a value amend keeps the recorded pivot; a hand-written pivot other than "middle" fails the step; scale_about_origin must be a boolean (upstream sketch_dimension_tests); fails_when=the pivot stays the
  // origin (the rectangle's middle moves from (35, 25) to (70, 50)), replay drops the recorded pivot (the replayed corners
  // differ), the pivot is recorded as a point (the moved square lands at x ~ 158..188, far from both) or only when it is
  // not the origin (a square drawn from the origin or about it, then moved, lands at 200..220), an old decision
  // replays about the drawing's middle, the lone circle's centre moves to (60, 0) or reports
  // `scaled`, the lone-circle skip drops its one-curve or its radius test, the value amend rebuilds the decision without
  // the pivot (the square jumps to x ~ 60..90), a malformed pivot replays unscaled and "ok", or scale_about_origin: 1 lands;
  // why_new=solidcraft sync to 22aa00d00726, the amend, malformed-pivot, flag and lone-circle rows from the /ship
  // coverage audit (each mutation passed the suite before), the moved-drawing rows (the audit found a recorded point
  // stale; /ship review p1's specialist and Red Team the origin-tied and origin-centred cases); seam=a fresh DocumentLog and Replayer over the session's entries; no_claim=the scale factor after an amend
  // resizes the drawing (it stays recorded; the dimension then solves the size).
  it("scales a free drawing about its middle and one tied to the origin about the origin", () => {
    const decision = (o: PilotCadOps, stepId: string) =>
      ([...o.entries()].reverse().map((x) => x.entry).find((x) => x.kind === "op" && x.stepId === stepId) as { decided?: { sketch?: SketchDecision } }).decided?.sketch;
    const replayed = (o: PilotCadOps) => {
      const log = new DocumentLog();
      for (const e of o.entries()) log.append(e.entry);
      return [...new Replayer(kernel, solver).replay(log.fold()).sketches.values()][0]!.model;
    };
    const corners = (m: { points: readonly { id: string; pos: readonly [number, number] }[] }, ids: readonly string[]) => ids.flatMap((id) => [...m.points.find((q) => q.id === id)!.pos]);

    const free = new PilotCadOps(kernel, solver);
    sketchOn(free);
    const sq = must(free.sketch.rectangleTwoPoint({ p0: [30, 20], p1: [40, 30] }, meta(free, "a square away from the origin")));
    const pts = sq.created!.points;
    const d = must(free.sketch.dimension({ entities: ["l1"], value: 20, scale_sketch: true }, meta(free, "20 wide")));
    expect(free.getState().steps.find((x) => x.stepId === d.feature)!.sketch!.scaled).toBe(2);
    expectClose(corners(view(free), pts), [25, 15, 45, 15, 45, 35, 25, 35], 1e-9);
    expect(decision(free, d.feature)!.scaledAbout).toBe("middle");
    expectClose(corners(replayed(free), pts), corners(view(free), pts), 1e-9);

    // The behaviour before #11043, on request.
    const asked = new PilotCadOps(kernel, solver);
    sketchOn(asked);
    must(asked.sketch.rectangleTwoPoint({ p0: [30, 20], p1: [40, 30] }, meta(asked, "the same square")));
    const a = must(asked.sketch.dimension({ entities: ["l1"], value: 20, scale_sketch: true, scale_about_origin: true }, meta(asked, "20 wide, about the origin")));
    expectClose(corners(view(asked), pts), [60, 40, 80, 40, 80, 60, 60, 60], 1e-9);
    expect(decision(asked, a.feature)!.scaledAbout).toBeUndefined();

    // scale_about_origin is a flag (upstream: "`scale_about_origin` must be true or false").
    expect(refused(asked.execute("sketch.dimension", { entities: ["l1"], value: 20, scale_sketch: true, scale_about_origin: 1 }, meta(asked, "about the origin, as a number")), "BadParams").what).toContain("/scale_about_origin must be true or false");

    // The free square's log with its dimension's recorded pivot rewritten (undefined: removed).
    const withPivot = (pivot: unknown) => {
      const log = new DocumentLog();
      for (const e of free.entries()) {
        const x = e.entry as { kind: string; stepId?: string; decided?: { sketch?: SketchDecision } };
        if (x.kind !== "op" || x.stepId !== d.feature) log.append(e.entry);
        else {
          const { scaledAbout, ...sk } = x.decided!.sketch!;
          void scaledAbout;
          log.append({ ...e.entry, decided: { sketch: pivot === undefined ? sk : { ...sk, scaledAbout: pivot } } } as typeof e.entry);
        }
      }
      return new Replayer(kernel, solver).replay(log.fold());
    };
    // A decision recorded before the port has no pivot: it replays about the origin, as it was decided.
    const oldModel = [...withPivot(undefined).sketches.values()][0]!.model;
    expectClose(corners(oldModel, pts), [60, 40, 80, 40, 80, 60, 60, 60], 1e-9);
    // A log written by hand with another pivot fails the step instead of replaying it unscaled.
    for (const bad of [[35, 25], "drawing", 1]) {
      const step = withPivot(bad).steps.find((x) => x.stepId === d.feature)!;
      expect([step.status, step.error]).toEqual(["failed", `the recorded scale pivot ${JSON.stringify(bad)} is not "middle"`]);
    }

    // An amend that moves the square: its dimension scales the moved square about its own middle, so it stays in place.
    const moved = new PilotCadOps(kernel, solver);
    sketchOn(moved);
    const ms = must(moved.sketch.rectangleTwoPoint({ p0: [30, 20], p1: [40, 30] }, meta(moved, "a square away from the origin")));
    must(moved.sketch.dimension({ entities: ["l1"], value: 20, scale_sketch: true }, meta(moved, "20 wide")));
    must(moved.amend(ms.feature, { p0: [100, 100], p1: [110, 110] }, meta(moved, "the square drawn elsewhere")));
    expectClose(corners(view(moved), ms.created!.points), [95, 95, 115, 95, 115, 115, 95, 115], 1e-9);
    // So does one drawn from the origin (tied to it when dimensioned) or about it (its middle the origin), then moved.
    for (const [p0, p1] of [[[0, 0], [10, 10]], [[-5, -5], [5, 5]]] as const) {
      const o = new PilotCadOps(kernel, solver);
      sketchOn(o);
      const r = must(o.sketch.rectangleTwoPoint({ p0: [...p0], p1: [...p1] }, meta(o, "a square at the origin")));
      const k = must(o.sketch.dimension({ entities: ["l1"], value: 20, scale_sketch: true }, meta(o, "20 wide")));
      expect(decision(o, k.feature)!.scaledAbout).toBe("middle");
      must(o.amend(r.feature, { p0: [100, 100], p1: [110, 110] }, meta(o, "the square drawn elsewhere")));
      expectClose(corners(view(o), r.created!.points), [95, 95, 115, 95, 115, 115, 95, 115], 1e-9);
    }

    // A value amend keeps the recorded pivot: the square stays about its middle (the solver stretches it unevenly, so the
    // middle is held to 5 mm; scaled about the origin it would sit near x = 75).
    must(free.amend(d.feature, { value: 30 }, meta(free, "30 wide")));
    const xs = corners(view(free), pts).filter((_, i) => i % 2 === 0);
    expectClose(Math.max(...xs) - Math.min(...xs), 30, 1e-9);
    expect(Math.abs((Math.max(...xs) + Math.min(...xs)) / 2 - 35)).toBeLessThan(5);
    expectClose(corners(view(free), pts).filter((_, i) => i % 2 === 1), [15, 15, 35, 35], 1e-9);

    // A rectangle drawn from the origin is tied to it: it grows away from the origin, as before.
    const tied = new PilotCadOps(kernel, solver);
    sketchOn(tied);
    const t = must(tied.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [10, 10] }, meta(tied, "a square from the origin"))).created!.points;
    must(tied.sketch.dimension({ entities: ["l1"], value: 20, scale_sketch: true }, meta(tied, "20 wide")));
    expectClose(corners(view(tied), t.slice(1)), [20, 0, 20, 20, 0, 20], 1e-9);

    // A lone circle's diameter changes only its radius, wherever the origin is and whatever the request.
    const disc = new PilotCadOps(kernel, solver);
    sketchOn(disc);
    must(disc.sketch.circleCenter({ center: [30, 0], radius: 5 }, meta(disc, "a circle away from the origin")));
    const c = must(disc.sketch.dimension({ entities: ["c1"], type: "diameter", value: 20, scale_sketch: true, scale_about_origin: true }, meta(disc, "20 across")));
    expect(disc.getState().steps.find((x) => x.stepId === c.feature)!.sketch!.scaled).toBeUndefined();
    const circle = view(disc).curves.find((x) => x.id === "c1") as { r: number; center: string };
    expectClose(circle.r, 10, 1e-6);
    expectClose([...pos(disc, circle.center)], [30, 0], 1e-6);
    // Its radius too.
    const rad = new PilotCadOps(kernel, solver);
    sketchOn(rad);
    must(rad.sketch.circleCenter({ center: [30, 0], radius: 5 }, meta(rad, "a circle away from the origin")));
    const rr = must(rad.sketch.dimension({ entities: ["c1"], type: "radius", value: 10, scale_sketch: true }, meta(rad, "radius 10")));
    expect(rad.getState().steps.find((x) => x.stepId === rr.feature)!.sketch!.scaled).toBeUndefined();
    expectClose([...pos(rad, "c1.center")], [30, 0], 1e-6);
    // A circle on the end of a line is not alone: its radius scales the drawing, about the middle of its points.
    const arm = new PilotCadOps(kernel, solver);
    sketchOn(arm);
    must(arm.sketch.line({ points: [[40, 0], [60, 0]] }, meta(arm, "an arm away from the origin")));
    must(arm.sketch.circleCenter({ center: "l1.end", radius: 5 }, meta(arm, "a boss on its end")));
    const ar = must(arm.sketch.dimension({ entities: ["c1"], type: "radius", value: 10, scale_sketch: true }, meta(arm, "radius 10")));
    expect(arm.getState().steps.find((x) => x.stepId === ar.feature)!.sketch!.scaled).toBe(2);
    expectClose([...pos(arm, "l1.start"), ...pos(arm, "l1.end")], [30, 0, 70, 0], 1e-9);
  });

  // Value: protects=a first dimension measured from the origin, and a driving constraint that holds a point to the origin
  // (upstream tied_to_axes), tie the drawing to the origin, so it scales about the origin (#11043); the dimension from
  // the origin records no pivot, so a fresh replay scales about the origin too; a driven (reference) dimension from the
  // origin ties nothing (upstream filters !c.driven); fails_when=the pivot
  // ignores the dimension being placed (the square scales about its middle to 25..45, then the solve squeezes it to
  // about 18.7 x 1.3 mm to reach the distance) or a tie to the origin off the drawing (the square scales to 25..45),
  // the dimension from the origin records "middle" (replay scales about the middle before the dimension is placed, and
  // the replayed square is squeezed), or a driven dimension counts as a tie (the square scales to 60..80);
  // why_new=/code-review of the 22aa00d0 port, the record, replay and driven rows from the /ship coverage audit (each
  // mutation passed the suite before); seam=a fresh DocumentLog and Replayer over the session's entries;
  // no_claim=dimension text positions (not scaled, TODOS.md); a from-origin step after an amend moves the drawing (the
  // recorded factor then fights the dimension, as for any amended first dimension).
  it("scales about the origin when the first dimension or a tie holds the drawing to it", () => {
    const corners = (o: PilotCadOps, ids: readonly string[]) => ids.flatMap((id) => [...pos(o, id)]);
    const fromOrigin = new PilotCadOps(kernel, solver);
    sketchOn(fromOrigin);
    const sq = must(fromOrigin.sketch.rectangleTwoPoint({ p0: [30, 20], p1: [40, 30] }, meta(fromOrigin, "a square away from the origin"))).created!.points;
    const d = must(fromOrigin.sketch.dimension({ entities: ["origin", sq[0]!], type: "distance", value: 2 * Math.hypot(30, 20), scale_sketch: true }, meta(fromOrigin, "its corner twice as far")));
    expect(fromOrigin.getState().steps.find((x) => x.stepId === d.feature)!.sketch!.scaled).toBe(2);
    expectClose(corners(fromOrigin, sq), [60, 40, 80, 40, 80, 60, 60, 60], 1e-9);
    // It records no pivot, so a fresh replay scales about the origin before the dimension is placed, as it was decided.
    const recorded = ([...fromOrigin.entries()].reverse().map((x) => x.entry).find((x) => x.kind === "op" && x.stepId === d.feature) as { decided?: { sketch?: SketchDecision } }).decided?.sketch;
    expect(recorded!.scaledAbout).toBeUndefined();
    const log = new DocumentLog();
    for (const e of fromOrigin.entries()) log.append(e.entry);
    const replayed = [...new Replayer(kernel, solver).replay(log.fold()).sketches.values()][0]!.model;
    expectClose(sq.flatMap((id) => [...replayed.points.find((q) => q.id === id)!.pos]), [60, 40, 80, 40, 80, 60, 60, 60], 1e-9);

    const held = new PilotCadOps(kernel, solver);
    sketchOn(held);
    must(held.sketch.point({ point: [0, 0] }, meta(held, "a point on the origin")));
    const hs = must(held.sketch.rectangleTwoPoint({ p0: [30, 20], p1: [40, 30] }, meta(held, "a square away from the origin"))).created!.points;
    must(held.sketch.dimension({ entities: ["l1"], value: 20, scale_sketch: true }, meta(held, "20 wide")));
    expectClose(corners(held, hs), [60, 40, 80, 40, 80, 60, 60, 60], 1e-9);

    // A reference dimension from the origin holds nothing: the first driving one scales the square about its middle.
    const ref = new PilotCadOps(kernel, solver);
    sketchOn(ref);
    const rs = must(ref.sketch.rectangleTwoPoint({ p0: [30, 20], p1: [40, 30] }, meta(ref, "a square away from the origin"))).created!.points;
    must(ref.sketch.dimension({ entities: ["origin", rs[0]!], type: "distance", driven: true }, meta(ref, "how far its corner is, for reference")));
    must(ref.sketch.dimension({ entities: ["l1"], value: 20, scale_sketch: true }, meta(ref, "20 wide")));
    expectClose(corners(ref, rs), [25, 15, 45, 15, 45, 35, 25, 35], 1e-9);
  });
});

describe("typed values while drawing", () => {
  // Value: protects=upstream sketch.draw.dimensioned: a shape and its typed values land as one step, each value a
  // driving dimension, and a value the sketch already determines becomes driven instead of refusing the shape, while
  // one it determines with another value refuses it (upstream propagates the dimension's conflict); fails_when=the
  // dimensions are dropped, land as separate steps, a determined one refuses the shape, or a conflict lands driven;
  // why_new=the value boxes of the line, rectangle and circle tools send it; seam=none.
  it("adds the typed dimensions with the shape, driven where the sketch already has them", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    const rev = ops.getState().revision;
    const r = must(ops.sketch.drawDimensioned({ command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [50, 20] }, dimensions: { width: 50, height: 20 } }, meta(ops, "a 50 × 20 plate")));
    expect(ops.getState().revision).toBe(rev + 1);
    expect(r.created!.dimensions).toHaveLength(2);
    expect(r.evaluation.sketch!.dof).toBe(0);
    // Drawn onto the plate's top side: the shared side's length is already the plate's width.
    const on = must(ops.sketch.drawDimensioned({ command: "sketch.rectangle.two_point", params: { p0: [0, 20], p1: [50, 30] }, dimensions: { width: 50, height: 10 } }, meta(ops, "a strip on top")));
    const kinds = view(ops).constraints.filter((c) => on.created!.dimensions.includes(c.id)).map((c) => c.driven);
    expect(kinds).toEqual([true, false]);
    const line = must(ops.sketch.drawDimensioned({ command: "sketch.line", params: { points: [[60, 0], [80, 10]] }, dimensions: { length: 30, angle: 45 } }, meta(ops, "a 30 mm line at 45°")));
    const [a, b] = [pos(ops, `${line.created!.curves[0]}.start`), pos(ops, `${line.created!.curves[0]}.end`)];
    expectClose(Math.hypot(b[0] - a[0], b[1] - a[1]), 30, 1e-9);
    expectClose((Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI, 45, 1e-9);
    refused(ops.sketch.drawDimensioned({ command: "sketch.circle.center", params: { center: [0, 50], radius: 5 }, dimensions: { width: 3 } }, meta(ops, "a circle's width")), "BadParams");
    // A typed width the shared side cannot take (it is 50) refuses the shape rather than landing as a reference.
    const rev2 = ops.getState().revision;
    expect(refused(ops.sketch.drawDimensioned({ command: "sketch.rectangle.two_point", params: { p0: [0, 30], p1: [50, 40] }, dimensions: { width: 45 } }, meta(ops, "a strip 45 wide on a 50 side")), "BadParams").what).toContain("width dimension conflicts");
    expect(ops.getState().revision).toBe(rev2);
  });

  // Value: protects=typed values for a circle (a diameter) and a centre arc (a radius; a typed sweep places the end
  // and adds no dimension), and an amend of the typed values replays the step with the new ones, a line's typed angle
  // read in degrees as the typed call reads it; fails_when=the circle or arc roles map to the wrong curve or kind, a
  // sweep adds a dimension, the amend keeps the old value, or the value edit writes an angle's degrees as radians (the
  // 60° edit is then refused as a line angle past 360°; one under 6.3° would land turned to that many radians);
  // why_new=pre-landing coverage audit, the angle edit added by the /ship coverage audit (dropping the conversion passed
  // the whole suite); seam=none; no_claim=an angle between two lines (sketch.dimension's value edit, "edits a dimension's
  // value without rescaling the sketch or flipping its angle").
  it("types a circle's diameter and an arc's radius, and amends them", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    const c = must(ops.sketch.drawDimensioned({ command: "sketch.circle.center", params: { center: [0, 0], radius: 3 }, dimensions: { diameter: 10 } }, meta(ops, "Ø10")));
    const r = () => (view(ops).curves.find((x) => x.id === c.created!.curves[0]) as { r: number }).r;
    expectClose(r(), 5, 1e-9);
    const a = must(ops.sketch.drawDimensioned({ command: "sketch.arc.center_point", params: { center: [30, 0], start: [35, 0], end: [30, 5] }, dimensions: { radius: 8, sweep: 120 } }, meta(ops, "R8, 120°")));
    expect(a.created!.dimensions).toHaveLength(1); // the typed sweep placed the end
    const arc = a.created!.curves[0]!;
    const ctr = pos(ops, `${arc}.center`);
    for (const end of ["start", "end"]) expectClose(Math.hypot(pos(ops, `${arc}.${end}`)[0] - ctr[0], pos(ops, `${arc}.${end}`)[1] - ctr[1]), 8, 1e-6);
    must(ops.amend(c.feature, { dimensions: { diameter: 12 } }, meta(ops, "Ø12")));
    expectClose(r(), 6, 1e-9);
    // A typed angle edited inline (the editor amends the shape's dimensions) is in degrees, as the typed call's.
    const l = must(ops.sketch.drawDimensioned({ command: "sketch.line", params: { points: [[60, 0], [80, 10]] }, dimensions: { length: 30, angle: 45 } }, meta(ops, "30 mm at 45°")));
    must(ops.amend(l.feature, { dimensions: { length: 30, angle: 60 } }, meta(ops, "60° instead")));
    const id = l.created!.curves[0]!;
    const [s, e] = [pos(ops, `${id}.start`), pos(ops, `${id}.end`)];
    expectClose((Math.atan2(e[1] - s[1], e[0] - s[0]) * 180) / Math.PI, 60, 1e-6);
    expectClose(Math.hypot(e[0] - s[0], e[1] - s[1]), 30, 1e-6);
  });

  // Value: protects=upstream 80fb02f0b (#10279): sketch.draw.dimensioned takes an ellipse's major_radius (a distance
  // from its centre to the end of its major axis; NuoCAD has no `major` dimension type) and minor_radius (a radius on
  // the ellipse, its minor radius), and the solve sizes the ellipse to them, as upstream's
  // an_ellipse_takes_a_typed_major_and_minor_radius (12 and 5 from a 10 × 4 drawing); fails_when=the ellipse is not a
  // dimensioned creator, the major radius lands on the minor one or on the axis line's full length; why_new=the Ellipse
  // tool's new value boxes send it; seam=none.
  it("types an ellipse's major and minor radius", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    const r = must(ops.sketch.drawDimensioned({ command: "sketch.ellipse", params: { center: [0, 0], major: [10, 0], minor_radius: 4 }, dimensions: { major_radius: 12, minor_radius: 5 } }, meta(ops, "a 24 × 10 ellipse")));
    const kinds = view(ops).constraints.filter((c) => r.created!.dimensions.includes(c.id)).map((c) => [c.kind.kind, (c.kind as { value: number }).value, c.driven]);
    expect(kinds).toEqual([["distance", 12, false], ["radius", 5, false]]);
    const e = view(ops).curves.find((c) => c.id === r.created!.curves[0]) as { type: string; r: number; center: string; major: string };
    expect(e.type).toBe("ellipse");
    expectClose(e.r, 5, 1e-6);
    const [c, m] = [pos(ops, e.center), pos(ops, e.major)];
    expectClose(Math.hypot(m[0] - c[0], m[1] - c[1]), 12, 1e-6);
    // An amend of the typed values replays the step with the new ones.
    must(ops.amend(r.feature, { dimensions: { major_radius: 15, minor_radius: 5 } }, meta(ops, "longer")));
    const [c2, m2] = [pos(ops, e.center), pos(ops, e.major)];
    expectClose(Math.hypot(m2[0] - c2[0], m2[1] - c2[1]), 15, 1e-6);
    expect(refused(ops.sketch.drawDimensioned({ command: "sketch.ellipse", params: { center: [40, 0], major: [50, 0], minor_radius: 4 }, dimensions: { radius: 5 } }, meta(ops, "a bare radius")), "BadParams").what).toContain("major_radius, minor_radius");
  });
});

describe("editing", () => {
  // Value: protects=deleting a curve takes its constraints and own points, keeps shared points another curve uses,
  // and construction toggles; fails_when=dangling constraints survive (the solver would throw) or shared points go;
  // why_new=Delete and X in the sketcher; seam=none.
  it("deletes curves with their constraints and toggles construction", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 10] }, meta(ops, "outline")));
    must(ops.sketch.construction({ curves: ["l1"] }, meta(ops, "the base is construction")));
    expect(view(ops).profiles).toHaveLength(0);
    must(ops.sketch.construction({ curves: ["l1"] }, meta(ops, "and back")));
    must(ops.sketch.delete({ entities: ["l2"] }, meta(ops, "drop the right side")));
    const v = view(ops);
    expect(v.curves.map((c) => c.id)).toEqual(["l1", "l3", "l4"]);
    expect(v.points.map((p) => p.id)).toEqual(["origin", "p1", "p2", "p3", "p4"]); // l2's points are l1's and l3's
    expect(v.constraints.some((c) => JSON.stringify(c.kind).includes('"l2"'))).toBe(false);
    expect(refused(ops.sketch.delete({ entities: ["origin"] }, meta(ops, "the origin")), "BadParams").what).toContain("origin");
  });

  // Value: protects=sketch.delete by point id takes the curves on that point (and their constraints), by constraint
  // id only the constraint, and an unknown id is refused with nothing appended; fails_when=a deleted point leaves a
  // curve without an end (the solver throws) or an unknown id deletes nothing silently; why_new=pre-landing coverage
  // audit; seam=none.
  it("deletes by point and constraint id and refuses unknown ids", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.line({ points: [[0, 0], [20, 0], [20, 10]], infer: true }, meta(ops, "an L")));
    const before = view(ops).constraints.map((c) => c.id);
    must(ops.sketch.delete({ entities: [before[0]!] }, meta(ops, "drop a constraint")));
    expect(view(ops).constraints.map((c) => c.id)).toEqual(before.slice(1));
    expect(view(ops).curves).toHaveLength(2);
    must(ops.sketch.delete({ entities: ["l2.end"] }, meta(ops, "drop the L's top point")));
    expect(view(ops).curves.map((c) => c.id)).toEqual(["l1"]);
    expect(view(ops).points.map((p) => p.id)).not.toContain("l2.end");
    const rev = ops.getState().revision;
    expect(refused(ops.sketch.delete({ entities: ["k99"] }, meta(ops, "a constraint that is not there")), "BadParams").what).toContain("unknown sketch entity k99");
    expect(ops.getState().revision).toBe(rev);
  });

  // Value: protects=a splitting line makes two regions whether it meets the outline at shared vertices or crosses it, and a
  // line ending on another's interior (a T-junction) or crossing it with a free end dangles and bounds nothing;
  // fails_when=crossings build garbage, a cut is missed, or dangling chains break the loop; why_new=profiles.ts is new
  // (crossings: the profiles.rs port); seam=none.
  it("splits regions at shared vertices and at crossings", () => {
    const m = emptySketch();
    const pts = ([[0, 0], [20, 0], [20, 10], [0, 10], [10, 0], [10, 10]] as const).map((p) => addPoint(m, p).id);
    const [a, b, c, d, e, f] = pts as [string, string, string, string, string, string];
    addLine(m, a, e), addLine(m, e, b), addLine(m, b, c), addLine(m, c, f), addLine(m, f, d), addLine(m, d, a);
    expect(findProfiles(m).profiles).toHaveLength(1);
    addLine(m, e, f); // the middle wall
    const two = findProfiles(m).profiles;
    expect(two.map((p) => p.area)).toEqual([100, 100]);
    const g = addPoint(m, [15, 5]).id;
    addLine(m, e, g); // dangling from a vertex: bounds nothing, crosses nothing
    expect(findProfiles(m).profiles).toHaveLength(2);
    // A line tangent to a circle only touches it: the disc stays a profile.
    const t = emptySketch();
    const disc = addCircle(t, { pos: [0, 0] }, 5);
    const ta = addPoint(t, [-8, 5]).id, tb = addPoint(t, [8, 5]).id;
    addLine(t, ta, tb);
    expect(findProfiles(t).profiles.map((p) => p.outer.segments[0]!.curveId)).toEqual([disc.id]);
    // A line ending on another's interior (a T-junction) with its other end free bounds nothing.
    const tj = addPoint(m, [5, 5]).id, tk = addPoint(m, [5, 0]).id;
    addLine(m, tj, tk); // ends on the bottom edge between its vertices
    expect(findProfiles(m).profiles.map((p) => p.area)).toEqual([100, 100]);
    const n = emptySketch();
    const nq = ([[0, 0], [10, 0], [10, 10], [0, 10]] as const).map((q) => addPoint(n, q).id);
    nq.forEach((q, k) => addLine(n, q, nq[(k + 1) % 4]!));
    addLine(n, addPoint(n, [5, -5]).id, addPoint(n, [5, 5]).id); // crosses the bottom edge, ends inside
    expect(findProfiles(n).profiles.map((p) => p.area)).toEqual([100]);
    const across = addLine(n, addPoint(n, [5, 5]).id, addPoint(n, [5, 15]).id); // carries on across the top edge
    const halves = findProfiles(n).profiles;
    expect(halves.map((p) => p.area)).toEqual([50, 50]);
    expect(halves.every((p) => p.outer.segments.some((x) => x.curveId === across.id))).toBe(true);
  });

  // Value: protects=upstream's without_overlaps: a rectangle drawn onto another's side (the two sides on top of each
  // other, tied at both corners) gives two profiles that share the earlier side, and they extrude as one fused body; a
  // rectangle whose side lies partly along another's cuts that side at its corners and shares the piece between, while
  // a line folded back along a side dangles and leaves the square's profile; fails_when=both coincident sides are
  // traced (one 200 mm² region over ten curve uses, QA ISSUE-001), a partial overlap is traced twice or not cut, or a
  // dangling fold-back costs the profile; why_new=pre-landing QA (partial overlaps: the profiles.rs port); seam=none.
  it("gives a rectangle drawn onto another's side two profiles, also where it covers part of the side", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [10, 10] }, meta(ops, "a")));
    must(ops.sketch.rectangleTwoPoint({ p0: [10, 0], p1: [20, 10] }, meta(ops, "b, on a's right side")));
    const v = view(ops);
    expect(v.profileError).toBeUndefined();
    expect(v.profiles.map((p) => p.area)).toEqual([100, 100]);
    expect(v.profiles.map((p) => [...p.curves].sort())).toEqual([["l1", "l2", "l3", "l4"], ["l2", "l5", "l6", "l7"]]); // l8 lies on l2
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 5, name: "Pair" }, meta(ops, "both")));
    expectClose(body(ops, "Pair").volume_mm3, 200 * 5, 1e-6);
    expect(body(ops, "Pair").faces).toBe(6); // fused across the shared side
    const m = emptySketch();
    const sq = ([[0, 0], [10, 0], [10, 10], [0, 10]] as const).map((q) => addPoint(m, q).id);
    sq.forEach((q, k) => addLine(m, q, sq[(k + 1) % 4]!));
    const side = ([[10, 2], [20, 2], [20, 8], [10, 8]] as const).map((q) => addPoint(m, q).id);
    side.forEach((q, k) => addLine(m, q, side[(k + 1) % 4]!)); // its left side runs along part of the square's right side
    const found = findProfiles(m).profiles;
    expect(found.map((p) => p.area)).toEqual([100, 60]);
    // The piece of the square's side between the corners bounds both; the side rectangle's own left side is on top of it.
    expect(found.map((p) => [...new Set(p.outer.segments.map((x) => x.curveId))].sort())).toEqual([["l1", "l2", "l3", "l4"], ["l2", "l5", "l6", "l7"]]);
    const f = emptySketch();
    const fq = ([[0, 0], [10, 0], [10, 10], [0, 10]] as const).map((q) => addPoint(f, q).id);
    fq.forEach((q, k) => addLine(f, q, fq[(k + 1) % 4]!));
    addLine(f, fq[2]!, addPoint(f, [10, 4]).id); // back down along the right side from its top corner
    expect(findProfiles(f).profiles.map((p) => p.area)).toEqual([100]);
  });

  // Value: protects=retracting the step that made a three-point arc's or a centre circle's through point fails that step
  // loudly (it names the gone point) instead of landing a curve nothing holds; fails_when=the through point's
  // point_on_curve is recorded as incidental (dropped quietly) or a gone through ref falls back to coordinates;
  // why_new=/ship coverage audit (prior gap, widened by the circle's through point at f79cbc216cf9); seam=none;
  // no_claim=amends of the post (the generic decision replay, covered in replay.test).
  it("fails an arc or circle whose through point's step is retracted", () => {
    for (const shape of ["arc", "circle"] as const) {
      const ops = new PilotCadOps(kernel, solver);
      sketchOn(ops);
      must(ops.sketch.line({ points: [[-20, 0], [20, 0]] }, meta(ops, "a chord")));
      const post = must(ops.sketch.line({ points: [[30, 10], [0, 10]], connect: false }, meta(ops, "a post")));
      const drawn = shape === "arc"
        ? must(ops.sketch.arcThreePoint({ start: "l1.start", end: "l1.end", through: "l2.end" }, meta(ops, "the arc")))
        : must(ops.sketch.circleCenter({ center: [0, 0], radius: 10, through: "l2.end", connect: false }, meta(ops, "the circle")));
      must(ops.retract(post.feature, meta(ops, "no post")));
      const step = ops.getState().steps.find((x) => x.stepId === drawn.feature)!;
      expect([shape, step.status]).toEqual([shape, "failed"]);
      expect(step.error).toContain("l2.end");
      expect(view(ops).curves.map((c) => c.id)).toEqual(["l1"]);
    }
  });

  // Value: protects=a MidPoint a/b step replays what it recorded after an earlier step changes: amended, what stayed
  // stays where the amend put it and the rest follows (a point to the line's middle, whichever was picked first, the
  // second line onto the first's middle); retracted, the step fails naming the entity that is gone, the reused midpoint
  // point included; fails_when=the step is re-decided on replay (the pick order lost), lands without what it named, or
  // fails quietly; why_new=/ship review (state machines: midpoint a/b retract and amend cells); seam=none;
  // no_claim=the UI's picks (the tool tests send them).
  it("replays MidPoint a/b steps across an amend or retract of an earlier step", () => {
    const failedOn = (o: PilotCadOps, step: string, gone: string) => {
      const st = o.getState().steps.find((x) => x.stepId === step)!;
      expect([st.status, st.error?.includes(gone)]).toEqual(["failed", true]);
    };
    const middleOf = (o: PilotCadOps, l: string) => {
      const [a, b] = [pos(o, `${l}.start`), pos(o, `${l}.end`)];
      return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    };
    for (const act of ["amend", "retract"] as const) {
      // The point first: the line stays and the point comes to its middle (upstream #5011), after the amend too.
      const a = new PilotCadOps(kernel, solver);
      sketchOn(a);
      const ps = must(a.sketch.point({ point: [40, 30] }, meta(a, "a post")));
      const p = ps.created!.points[0]!;
      must(a.sketch.line({ points: [[0, 0], [20, 0]], connect: false }, meta(a, "a beam")));
      const am = must(a.sketch.constraintMidpoint({ a: p, b: "l1" }, meta(a, "the post to the beam's middle")));
      if (act === "amend") {
        must(a.amend(ps.feature, { point: [50, 40] }, meta(a, "the post moved")));
        expectClose([...pos(a, "l1.start"), ...pos(a, "l1.end")], [0, 0, 20, 0], 1e-9);
        expectClose(pos(a, p), [10, 0], 1e-6);
      } else {
        must(a.retract(ps.feature, meta(a, "no post")));
        failedOn(a, am.feature, p);
      }
      // The line first: the point comes to the line's middle.
      const b = new PilotCadOps(kernel, solver);
      sketchOn(b);
      const ls = must(b.sketch.line({ points: [[0, 0], [20, 0]], connect: false }, meta(b, "a rail")));
      const qs = must(b.sketch.point({ point: [40, 40] }, meta(b, "a point")));
      const q = qs.created!.points[0]!;
      const bm = must(b.sketch.constraintMidpoint({ a: "l1", b: q }, meta(b, "the point to the rail's middle")));
      if (act === "amend") {
        must(b.amend(ls.feature, { points: [[0, 10], [30, 10]] }, meta(b, "the rail moved")));
        expectClose([...pos(b, "l1.start"), ...pos(b, "l1.end")], [0, 10, 30, 10], 1e-9);
        expectClose(pos(b, q), [15, 10], 1e-6);
      } else {
        must(b.retract(qs.feature, meta(b, "no point")));
        failedOn(b, bm.feature, q);
      }
      // Two lines: the second's middle comes to the first's.
      const c = new PilotCadOps(kernel, solver);
      sketchOn(c);
      const c1 = must(c.sketch.line({ points: [[0, 0], [20, 0]], connect: false }, meta(c, "a base")));
      const c2 = must(c.sketch.line({ points: [[5, 10], [35, 14]], connect: false }, meta(c, "a slant")));
      const cm = must(c.sketch.constraintMidpoint({ a: "l1", b: "l2" }, meta(c, "centred")));
      if (act === "amend") {
        must(c.amend(c1.feature, { points: [[0, 5], [40, 5]] }, meta(c, "the base moved")));
        expectClose([...pos(c, "l1.start"), ...pos(c, "l1.end")], [0, 5, 40, 5], 1e-9);
        expectClose(middleOf(c, "l2"), [20, 5], 1e-6);
      } else {
        must(c.retract(c2.feature, meta(c, "no slant")));
        failedOn(c, cm.feature, "l2");
      }
    }
    // Two lines through a midpoint point the first already held: retracting the step that placed it fails this one too.
    const d = new PilotCadOps(kernel, solver);
    sketchOn(d);
    must(d.sketch.line({ points: [[0, 0], [20, 0]], connect: false }, meta(d, "a base")));
    must(d.sketch.line({ points: [[5, 10], [35, 14]], connect: false }, meta(d, "a slant")));
    const pa = must(d.sketch.point({ point: [10, 0] }, meta(d, "the base's middle")));
    must(d.sketch.constraintMidpoint({ point: pa.created!.points[0]!, line: "l1" }, meta(d, "held on the base")));
    const dm = must(d.sketch.constraintMidpoint({ a: "l1", b: "l2" }, meta(d, "centred through it")));
    must(d.retract(pa.feature, meta(d, "no middle point")));
    failedOn(d, dm.feature, pa.created!.points[0]!);
  });

  // Value: protects=a sketch edit records the ids it minted, so an amend or retract of an earlier step never renumbers a
  // later one: the slant stays l3 when the line before it loses a segment (and the parallel on the gone l2 fails
  // loudly), the other lines keep theirs when the first goes, the second of two rectangles keeps l5..l8 when the first
  // goes, an amended rectangle keeps its ids and the constraint a later step put on them (and spends no others), and an
  // id once minted is never minted again, not even a retracted step's; fails_when=ids are numbered by step order again
  // (the slant would become l2 and the parallel would hold it), or a new line takes a retracted line's id; why_new=TODOS P1 "Freeze
  // replay-derived decisions" replaced the refusal guard of review passes 1 to 3; seam=none.
  it("keeps the ids later steps name across an amend or retract of an earlier step", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    const a = must(ops.sketch.line({ points: [[0, 0], [20, 0], [20, 10]] }, meta(ops, "two segments")));
    must(ops.sketch.line({ points: [[30, 0], [40, 10]] }, meta(ops, "a slant")));
    const par = must(ops.sketch.constraintParallel({ a: "l2", b: "l3" }, meta(ops, "the slant follows the second segment")));
    must(ops.amend(a.feature, { points: [[0, 0], [20, 0]] }, meta(ops, "one segment")));
    expect(view(ops).curves.map((c) => c.id)).toEqual(["l1", "l3"]);
    const lost = ops.getState().steps.find((x) => x.stepId === par.feature)!;
    expect(lost.status).toBe("failed");
    expect(lost.error).toContain("l2");
    // Two segments again: the second is minted afresh (l2 is spent), so the parallel still names nothing.
    must(ops.amend(a.feature, { points: [[0, 0], [25, 0], [25, 10]] }, meta(ops, "two segments again")));
    const ids = view(ops).curves.map((c) => c.id);
    expect([ids[0], ids.length, ids.at(-1)]).toEqual(["l1", 3, "l3"]);
    expect(ids).not.toContain("l2");

    const o = new PilotCadOps(kernel, solver);
    sketchOn(o);
    const first = must(o.sketch.line({ points: [[0, 0], [10, 0]] }, meta(o, "l1")));
    must(o.sketch.line({ points: [[0, 5], [10, 6]] }, meta(o, "l2")));
    must(o.sketch.line({ points: [[0, 10], [10, 12]] }, meta(o, "l3")));
    must(o.sketch.constraintHorizontalVertical({ line: "l2", mode: "horizontal" }, meta(o, "l2 level")));
    must(o.retract(first.feature, meta(o, "drop l1")));
    expect(view(o).curves.map((c) => c.id)).toEqual(["l2", "l3"]);
    expect(o.getState().steps.map((x) => x.status)).toEqual(["ok", "retracted", "ok", "ok", "ok"]);
    expectClose(pos(o, "l2.end")[1], pos(o, "l2.start")[1], 1e-9);
    // A retracted step's ids are spent too: the line after a retracted l4 is l5.
    const fourth = must(o.sketch.line({ points: [[0, 20], [10, 20]] }, meta(o, "l4")));
    expect(fourth.created!.curves).toEqual(["l4"]);
    must(o.retract(fourth.feature, meta(o, "drop l4")));
    expect(must(o.sketch.line({ points: [[0, 30], [10, 30]] }, meta(o, "l5"))).created!.curves).toEqual(["l5"]);

    const two = new PilotCadOps(kernel, solver);
    sketchOn(two);
    const ra = must(two.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [10, 10] }, meta(two, "a")));
    must(two.sketch.rectangleTwoPoint({ p0: [20, 0], p1: [30, 10] }, meta(two, "b")));
    must(two.retract(ra.feature, meta(two, "drop a")));
    expect(view(two).curves.map((c) => c.id)).toEqual(["l5", "l6", "l7", "l8"]);

    // An amended rectangle keeps its ids (and the constraints it adds by what they hold), so a later parallel still holds.
    const am = new PilotCadOps(kernel, solver);
    sketchOn(am);
    const rect = must(am.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 10] }, meta(am, "outline")));
    must(am.sketch.line({ points: [[0, 20], [10, 25]] }, meta(am, "a slant")));
    must(am.sketch.constraintParallel({ a: "l5", b: "l1" }, meta(am, "the slant follows the base")));
    const sides = view(am).constraints.filter((c) => c.kind.kind === "horizontal" || c.kind.kind === "vertical").map((c) => c.id);
    must(am.amend(rect.feature, { p0: [5, 5], p1: [35, 25] }, meta(am, "moved and larger")));
    expect(view(am).curves.map((c) => c.id)).toEqual(["l1", "l2", "l3", "l4", "l5"]);
    expect(view(am).points.map((q) => q.id).slice(0, 5)).toEqual(["origin", "p1", "p2", "p3", "p4"]);
    expect(view(am).constraints.filter((c) => c.kind.kind === "horizontal" || c.kind.kind === "vertical").map((c) => c.id)).toEqual(sides);
    expect(am.getState().steps.every((x) => x.status === "ok")).toBe(true);
    expectClose(pos(am, "l5.end")[1] - pos(am, "l5.start")[1], 0, 1e-9);
    // The ids the amend's re-run minted before it took its own back are not spent: the next line is l6.
    expect(must(am.sketch.line({ points: [[0, 40], [10, 40]] }, meta(am, "another"))).created!.curves).toEqual(["l6"]);
  });

  // Value: protects=profile finding stays cheap and bounded: circles that cannot meet (concentric rings) cost no pair
  // comparisons (they trace within a budget of zero), and a sketch past the work budget reports that it is too large
  // instead of holding the worker; fails_when=40 concentric circles are compared pair by pair (review pass 3 measured
  // 2.4 s per snapshot when they were compared segment by segment) or a huge sketch traces without bound;
  // why_new=pre-landing review pass 3 (performance, security); seam=findProfiles' work option; no_claim=the budget's
  // exact size.
  it("traces concentric circles without comparing them and stops at its work budget", () => {
    const m = emptySketch();
    for (let i = 0; i < 40; i++) addCircle(m, { pos: [0, 0], ref: "origin" }, 2000 + 10 * i);
    // A budget of no segment comparisons at all: circles that cannot meet are never compared.
    const rings = findProfiles(m, { work: 0 });
    expect(rings.error).toBeUndefined();
    expect(rings.profiles).toHaveLength(40); // 39 rings and the inner disc
    const r = emptySketch();
    const q = ([[0, 0], [10, 0], [10, 10], [0, 10]] as const).map((p) => addPoint(r, p).id);
    q.forEach((a, k) => addLine(r, a, q[(k + 1) % 4]!));
    addCircle(r, { pos: [5, 5] }, 6); // crosses the square: segments must be compared
    expect(findProfiles(r, { work: 0 }).error).toContain("too large to find its profiles");
    expect(findProfiles(r, { work: 4 }).error).toContain("too large to find its profiles"); // the circle meets four sides
    expect(findProfiles(r, { work: 8 }).profiles).toHaveLength(9); // and each side meets two others
  });

  // Value: protects=an extrude's index pick, a fillet's index pick, a rebind by index and the ties a drawing made are
  // recorded when they land, so an amend or retract of an earlier step lands and later steps keep what they meant: the
  // small disc stays the extruded profile after it grows past the large one, the 40 mm bottom edge of l1 stays rounded
  // after the puck before it goes (its index then names a 30 mm edge), a rebind by index keeps its edge after a construction line before the outline goes, a rectangle
  // drawn onto a corner follows that corner when a dimension moves it and loses only its tie when the corner goes, and
  // a region that is gone fails the extrude loudly; fix and construction steps keep the value they took;
  // fails_when=a later pick or tie is decided again from the changed design (the other disc, another edge, another
  // corner); why_new=TODOS P1 "Freeze replay-derived decisions" replaced the refusal guard of review pass 3; seam=none.
  it("keeps what later steps picked and tied across an amend or retract of an earlier step", () => {
    const ix = new PilotCadOps(kernel, solver);
    sketchOn(ix);
    const small = must(ix.sketch.circleCenter({ center: [0, 0], radius: 5 }, meta(ix, "a small disc")));
    must(ix.sketch.circleCenter({ center: [100, 0], radius: 20 }, meta(ix, "a large disc")));
    must(ix.sketch.finish({}, meta(ix, "done")));
    const pick = must(ix.solid.extrude({ distance: 1, profiles: [1], name: "Small" }, meta(ix, "the second profile by area: the small disc")));
    expect(ix.entries().find((x) => x.entry.kind === "op" && x.entry.stepId === pick.feature)!.entry).toMatchObject({ decided: { profiles: [{ curves: ["c1"] }] } });
    must(ix.amend(small.feature, { radius: 30 }, meta(ix, "the small disc grows past the large one")));
    expectClose(body(ix, "Small").volume_mm3, Math.PI * 900, 1e-6);

    const f = new PilotCadOps(kernel, solver);
    sketchOn(f);
    const disc = must(f.sketch.circleCenter({ center: [200, 0], radius: 5 }, meta(f, "a puck")));
    must(f.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(f, "a plate")));
    must(f.sketch.finish({}, meta(f, "done")));
    const e = must(f.solid.extrude({ distance: 10, name: "B" }, meta(f, "plate and puck")));
    // The 40 mm bottom edge by index: without the puck its index names the 30 mm edge.
    const bottom = e.edges!.find((x) => x.role === "bottom|side:l1")!.index;
    const byIndex = must(f.solid.fillet({ edges: [{ step: e.feature, index: bottom }], radius: 2 }, meta(f, "the l1 bottom edge by index")));
    must(f.retract(disc.feature, meta(f, "no puck")));
    expect(f.getState().steps.find((x) => x.stepId === byIndex.feature)!.status).toBe("ok");
    const now = f.getState().steps.find((x) => x.stepId === e.feature)!.topology!.edges;
    expect(now.find((x) => x.index === bottom)!.role).not.toBe("bottom|side:l1"); // the index moved
    expectClose(40 * 30 * 10 - body(f, "B").volume_mm3!, (4 - Math.PI) * 40, 1e-6); // the 40 mm edge, not the 30 mm one

    const rb = new PilotCadOps(kernel, solver);
    must(rb.sketch.create({ plane: "XY" }, meta(rb, "s1")));
    must(rb.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(rb, "outline 1")));
    must(rb.sketch.finish({}, meta(rb, "done 1")));
    const e1 = must(rb.solid.extrude({ distance: 10, name: "A" }, meta(rb, "A")));
    const fa = must(rb.solid.fillet({ edges: [{ step: e1.feature, role: "side:l1|side:l2" }], radius: 2 }, meta(rb, "round A")));
    must(rb.sketch.create({ plane: "XY" }, meta(rb, "s2")));
    const stray = must(rb.sketch.line({ points: [[100, 100], [110, 100]], construction: true }, meta(rb, "construction")));
    must(rb.sketch.rectangleTwoPoint({ p0: [0, 50], p1: [40, 80] }, meta(rb, "outline 2")));
    must(rb.sketch.finish({}, meta(rb, "done 2")));
    must(rb.retract(e1.feature, meta(rb, "drop A")));
    const e2 = must(rb.solid.extrude({ distance: 10, name: "A" }, meta(rb, "A from s2")));
    const edge = e2.edges!.find((x) => x.role === "side:l2|side:l3")!.index;
    must(rb.resolve(rb.getState().conflicts[0]!.conflictKey, { rebind: { step: e2.feature, index: edge } }, meta(rb, "rebind by index")));
    must(rb.retract(stray.feature, meta(rb, "drop the construction line")));
    expect(rb.getState().steps.find((x) => x.stepId === fa.feature)!.status).toBe("ok");
    expectClose(body(rb, "A").volume_mm3, 40 * 30 * 10 - (4 - Math.PI) * 10, 1e-6);

    const tie = new PilotCadOps(kernel, solver);
    sketchOn(tie);
    const r1 = must(tie.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [10, 10] }, meta(tie, "R1")));
    const w = must(tie.sketch.dimension({ entities: ["l1"], value: 20, scale_sketch: true }, meta(tie, "20 wide")));
    const r2 = must(tie.sketch.rectangleTwoPoint({ p0: [20, 20], p1: [30, 30] }, meta(tie, "R2 on R1's corner")));
    // R2's first corner merged into R1's p3 (upstream #20489): its sides run from p3 and follow it.
    const startOfR2 = (ops: PilotCadOps) => (view(ops).curves.find((c) => c.id === "l5") as { start: string }).start;
    expect(startOfR2(tie)).toBe("p3");
    must(tie.amend(w.feature, { value: 30 }, meta(tie, "30 wide")));
    expectClose(pos(tie, "p3"), [30, 20], 1e-6);
    expect(startOfR2(tie)).toBe("p3");
    must(tie.retract(r1.feature, meta(tie, "no R1")));
    expect(startOfR2(tie)).toBe("p5"); // its own point again, where it was drawn
    expect(view(tie).constraints.some((c) => c.kind.kind === "coincident")).toBe(false);
    expect(view(tie).curves.map((c) => c.id)).toEqual(["l5", "l6", "l7", "l8"]);
    expect(tie.getState().steps.find((x) => x.stepId === r2.feature)!.status).toBe("ok");
    expect(tie.getState().steps.find((x) => x.stepId === w.feature)!.status).toBe("failed"); // it dimensions R1's gone base

    const gone = new PilotCadOps(kernel, solver);
    sketchOn(gone);
    const sq = must(gone.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [10, 10] }, meta(gone, "a square")));
    must(gone.sketch.finish({}, meta(gone, "done")));
    const ex = must(gone.solid.extrude({ distance: 5, profiles: [0], name: "B" }, meta(gone, "the square by index")));
    must(gone.retract(sq.feature, meta(gone, "no square")));
    expect(gone.getState().steps.find((x) => x.stepId === ex.feature)!.status).toBe("failed");

    // Toggles record their value: retracting the first of two fix toggles leaves the second an unfix.
    const tg = new PilotCadOps(kernel, solver);
    sketchOn(tg);
    must(tg.sketch.line({ points: [[5, 5], [25, 5]] }, meta(tg, "a")));
    const fixIt = must(tg.sketch.constraintFix({ entity: "l1" }, meta(tg, "pin it")));
    const unfix = must(tg.sketch.constraintFix({ entity: "l1" }, meta(tg, "release it")));
    expect(tg.foldedSteps().find((x) => x.stepId === fixIt.feature)!.params["fixed"]).toBe(true);
    expect(tg.foldedSteps().find((x) => x.stepId === unfix.feature)!.params["fixed"]).toBe(false);
    must(tg.retract(fixIt.feature, meta(tg, "never pinned")));
    expect(view(tg).constraints.some((c) => c.kind.kind === "fix")).toBe(false);
    const cons = must(tg.sketch.construction({ curves: ["l1"] }, meta(tg, "construction")));
    expect(tg.foldedSteps().find((x) => x.stepId === cons.feature)!.params["value"]).toBe(true);
  });

  // Value: protects=an amend of a sketch edit is tried first and refused, as the edit itself would be, when the amended
  // step would fail (a zero-length line, a constraint between a line and itself), with nothing appended and every step
  // still built; a sketch edit's /sketch cannot move; an amend that applies re-solves what follows; fails_when=the
  // amend lands and replays the step as failed (the line drops out of the sketch with what is built on it), or the
  // /sketch guard covers only rectangles; why_new=amend's dry run for sketch edits is new; seam=none; no_claim=amends of
  // sketch.finish and extrudes (tests/cadops-edges.test.ts).
  it("refuses an amend the sketch edit would refuse and keeps the step built", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    const a = must(ops.sketch.line({ points: [[0, 0], [20, 5]] }, meta(ops, "a")));
    must(ops.sketch.line({ points: [[0, 10], [20, 18]] }, meta(ops, "b")));
    const par = must(ops.sketch.constraintParallel({ a: "l1", b: "l2" }, meta(ops, "b follows a")));
    const rev = ops.getState().revision;
    expect(refused(ops.amend(a.feature, { points: [[3, 3], [3, 3]] }, meta(ops, "a zero-length line")), "BadParams").what).toContain("zero-length");
    expect(refused(ops.amend(par.feature, { b: "l1" }, meta(ops, "parallel to itself")), "BadParams").what).toContain("distinct");
    refused(ops.amend(a.feature, { sketch: "elsewhere" }, meta(ops, "into another sketch")), "BadParams");
    expect(ops.getState().revision).toBe(rev);
    expect(ops.getState().steps.map((s) => s.status)).toEqual(["ok", "ok", "ok", "ok"]);
    expectClose(pos(ops, "l1.end"), [20, 5], 1e-9);
    must(ops.amend(a.feature, { points: [[0, 0], [40, 0]] }, meta(ops, "a longer, level line")));
    expectClose(pos(ops, "l1.end"), [40, 0], 1e-9);
    const [s, e] = [pos(ops, "l2.start"), pos(ops, "l2.end")];
    expectClose(e[1] - s[1], 0, 1e-9); // the parallel re-solved against the amended line
  });

  // Value: protects=upstream #3838 (ported at 2741cd9a8b0b): sketch.cancel takes the open sketch away as one entry that
  // Undo brings back open with what was drawn, also after amends and retracts of the sketch's own steps, what was drawn
  // going with it (no failed step, no warning; an amend of it refused naming that sketch and Undo), and is refused (Disabled, naming edit.undo, nothing appended) with no
  // sketch open, once the sketch was finished before, or when something outside it changed since it was created;
  // fails_when=cancel leaves the sketch or its geometry behind, leaves its steps failed to warn on every later answer,
  // takes more than one Undo to bring back, reverts a sketch that was reopened by undoing its finish, drops an amend made
  // to an earlier step, or counts an amend or retract inside the sketch as outside it; why_new=solidcraft sync to
  // 2741cd9a8b0b, the own-edits row (/ship coverage audit: reading every non-op entry as outside passed the suite), the
  // warnings row (2026-10-25 state-machine review and QA); seam=none;
  // no_claim=Edit Sketch on a finished sketch (not ported, so a sketch opens only by creation).
  it("cancels the open sketch as one step that Undo brings back", () => {
    const ops = new PilotCadOps(kernel, solver);
    refused(ops.sketch.cancel({}, meta(ops, "nothing open")), "Disabled");
    const sk = sketchOn(ops);
    const outline = must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 10] }, meta(ops, "outline")));
    const rev = ops.getState().revision;
    const c = must(ops.sketch.cancel({}, meta(ops, "never mind")));
    expect([c.feature, ops.getState().revision, ops.getState().activeSketch]).toEqual([sk.feature, rev + 1, null]);
    expect(ops.sketches()).toEqual([]);
    // What was drawn goes with the sketch: no failed step left behind to warn on this and every later answer. An amend of
    // it is refused by naming the sketch it went with, and Undo.
    const outlineStatus = () => ops.getState().steps.find((x) => x.stepId === outline.feature)!.status;
    expect([outlineStatus(), c.warnings]).toEqual(["retracted", []]);
    const gone = refused(ops.amend(outline.feature, { p1: [30, 10] }, meta(ops, "a bigger outline")), "BadParams");
    expect([gone.what.includes(`went with sketch ${sk.feature}`), gone.what.includes("undoing back past that retract")]).toEqual([true, true]);
    expect(refused(ops.retract(outline.feature, meta(ops, "drop the outline")), "BadParams").what).toContain(`went with sketch ${sk.feature}`);
    expect(ops.getState().revision).toBe(rev + 1);
    must(ops.undo(meta(ops, "back to it")));
    expect(outlineStatus()).toBe("ok");
    expect(ops.getState().activeSketch).toBe(sk.feature);
    expect(view(ops).curves.map((x) => x.id)).toEqual(["l1", "l2", "l3", "l4"]);
    // Finished, then opened again by undoing the finish: Undo is the way back.
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.undo(meta(ops, "not done")));
    const again = ops.getState().revision;
    const reopened = refused(ops.sketch.cancel({}, meta(ops, "never mind")), "Disabled");
    expect([reopened.what.includes("finished before"), reopened.context["satisfiedBy"]]).toEqual([true, "edit.undo"]);
    expect(ops.getState().revision).toBe(again);
    // Something outside the sketch changed while it was open.
    const two = new PilotCadOps(kernel, solver);
    sketchOn(two);
    must(two.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 10] }, meta(two, "outline")));
    must(two.sketch.finish({}, meta(two, "done")));
    const plate = must(two.solid.extrude({ distance: 5 }, meta(two, "a plate")));
    sketchOn(two);
    must(two.amend(plate.feature, { distance: 8 }, meta(two, "thicker, meanwhile")));
    expect(refused(two.sketch.cancel({}, meta(two, "never mind")), "Disabled").what).toContain("outside the sketch");
    refused(two.execute("sketch.cancel", { sketch: "x" }, meta(two, "a param it does not take")), "BadParams");
    // An amend and a retract of the sketch's own steps are edits inside it: cancel still takes it away, and Undo brings it
    // back as they left it.
    const own = new PilotCadOps(kernel, solver);
    sketchOn(own);
    const line = must(own.sketch.line({ points: [[0, 0], [20, 0]] }, meta(own, "a line")));
    const extra = must(own.sketch.line({ points: [[0, 10], [20, 10]], connect: false }, meta(own, "another")));
    must(own.amend(line.feature, { points: [[0, 0], [30, 0]] }, meta(own, "longer")));
    must(own.retract(extra.feature, meta(own, "not that one")));
    must(own.sketch.cancel({}, meta(own, "never mind")));
    expect([own.getState().activeSketch, own.sketches()]).toEqual([null, []]);
    must(own.undo(meta(own, "back to it")));
    expect(view(own).curves.map((x) => x.id)).toEqual(["l1"]);
    expectClose(pos(own, "l1.end"), [30, 0], 1e-9);
  });
});

describe("amend and retract of each sketch edit kind", () => {
  /** A sketch with a 20 x 10 outline (l1..l4), the step under test, and its result. */
  const setup = (add: (ops: PilotCadOps) => OpResult) => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 10] }, meta(ops, "outline")));
    return { ops, step: add(ops) };
  };
  const curves = (ops: PilotCadOps) => view(ops).curves.map((c) => c.id);
  const kinds = (ops: PilotCadOps) => view(ops).constraints.map((c) => c.kind.kind);
  const len = (ops: PilotCadOps, a: string, b: string) => Math.hypot(pos(ops, b)[0] - pos(ops, a)[0], pos(ops, b)[1] - pos(ops, a)[1]);
  const rows: [string, () => void][] = [
    ["a circle, an arc or a point retracts with what it made", () => {
      for (const add of [
        (o: PilotCadOps) => must(o.sketch.circleCenter({ center: [40, 0], radius: 3 }, meta(o, "a disc"))),
        (o: PilotCadOps) => must(o.sketch.arcCenterPoint({ center: [40, 0], start: [43, 0], sweep: 90 }, meta(o, "an arc"))),
        (o: PilotCadOps) => must(o.sketch.point({ point: [40, 5] }, meta(o, "a point"))),
      ]) {
        const { ops, step } = setup(add);
        must(ops.retract(step.feature, meta(ops, "drop it")));
        expect(curves(ops)).toEqual(["l1", "l2", "l3", "l4"]);
        expect(view(ops).points.map((p) => p.id)).toEqual(["origin", "p1", "p2", "p3", "p4"]);
      }
    }],
    ["a dimensioned shape retracts with its dimensions", () => {
      const { ops, step } = setup((o) => must(o.sketch.drawDimensioned({ command: "sketch.circle.center", params: { center: [40, 0], radius: 3 }, dimensions: { diameter: 8 } }, meta(o, "Ø8"))));
      must(ops.retract(step.feature, meta(ops, "drop it")));
      expect(curves(ops)).toEqual(["l1", "l2", "l3", "l4"]);
      expect(kinds(ops)).not.toContain("diameter");
    }],
    ["a constraint retracts and frees what it held", () => {
      const { ops, step } = setup((o) => must(o.sketch.constraintEqual({ a: "l1", b: "l2" }, meta(o, "a square"))));
      const held = view(ops).report.dof;
      must(ops.retract(step.feature, meta(ops, "drop it")));
      expect(view(ops).report.dof).toBe(held + 1);
      expectClose(pos(ops, "p3"), [20, 10], 1e-9);
    }],
    ["a scaling first dimension retracts and the sketch is its drawn size again", () => {
      const { ops, step } = setup((o) => must(o.sketch.dimension({ entities: ["l1"], value: 40, scale_sketch: true }, meta(o, "40 wide"))));
      expectClose(pos(ops, "p3"), [40, 20], 1e-9);
      must(ops.retract(step.feature, meta(ops, "drop it")));
      expectClose(pos(ops, "p3"), [20, 10], 1e-9);
    }],
    ["an angle dimension retracts", () => {
      const { ops, step } = setup((o) => {
        must(o.sketch.line({ points: ["l1.start", [10, 20]] }, meta(o, "a slant")));
        return must(o.sketch.dimension({ entities: ["l1", "l5"], value: 45 }, meta(o, "45°")));
      });
      must(ops.retract(step.feature, meta(ops, "drop it")));
      expect(kinds(ops)).not.toContain("angle");
    }],
    ["a dimension that did not scale is amended in its value only", () => {
      const { ops, step } = setup((o) => {
        must(o.sketch.dimension({ entities: ["l1"], value: 20, scale_sketch: true }, meta(o, "20 wide, as drawn")));
        return must(o.sketch.dimension({ entities: ["l2"], value: 10, scale_sketch: true }, meta(o, "10 tall, as drawn")));
      });
      must(ops.amend(step.feature, { value: 15 }, meta(ops, "15 tall")));
      // The amend kept the recorded dimension (no scale factor: it scaled nothing) with the new value.
      const amended = [...ops.entries()].map((x) => x.entry).reverse().find((x) => x.kind === "amend" && x.stepId === step.feature) as { decided?: { sketch?: { scaled?: number; primary?: string; constraints: { id: string; kind: { value?: number } }[] } } };
      const d = amended.decided!.sketch!;
      expect(d.scaled).toBeUndefined();
      expect(d.constraints.find((c) => c.id === d.primary)!.kind.value).toBe(15);
      expectClose([len(ops, "p1", "p2"), len(ops, "p2", "p3")], [20, 15], 1e-9);
      must(ops.retract(step.feature, meta(ops, "drop it")));
      expect(kinds(ops).filter((k) => k === "length")).toHaveLength(1);
    }],
    ["a delete is amended to remove other entities, and retracted to bring them back under their ids", () => {
      const { ops, step } = setup((o) => must(o.sketch.delete({ entities: ["l2"] }, meta(o, "drop the right side"))));
      must(ops.amend(step.feature, { entities: ["l4"] }, meta(ops, "the left side instead")));
      expect(curves(ops)).toEqual(["l1", "l2", "l3"]);
      must(ops.retract(step.feature, meta(ops, "keep everything")));
      expect(curves(ops)).toEqual(["l1", "l2", "l3", "l4"]);
    }],
    ["a construction switch is amended and retracted, and the profile follows", () => {
      const { ops, step } = setup((o) => must(o.sketch.construction({ curves: ["l1"] }, meta(o, "the base is construction"))));
      expect(view(ops).profiles).toHaveLength(0);
      must(ops.amend(step.feature, { value: false }, meta(ops, "normal after all")));
      expect(view(ops).profiles).toHaveLength(1);
      must(ops.amend(step.feature, { value: true }, meta(ops, "construction again")));
      must(ops.retract(step.feature, meta(ops, "drop the switch")));
      expect(view(ops).profiles).toHaveLength(1);
    }],
    ["a finish is amended within its sketch, never into another", () => {
      const { ops } = setup((o) => must(o.sketch.finish({}, meta(o, "done"))));
      const finish = ops.getState().steps.find((x) => x.command === "sketch.finish")!;
      const sketch = String(ops.foldedSteps().find((x) => x.stepId === finish.stepId)!.params["sketch"]);
      must(ops.amend(finish.stepId, { sketch }, meta(ops, "the same sketch")));
      expect(ops.getState().steps.every((x) => x.status === "ok")).toBe(true);
      refused(ops.amend(finish.stepId, { sketch: "elsewhere" }, meta(ops, "another sketch")), "BadParams");
    }],
  ];
  // Value: protects=the state matrix's amend and retract rows for each kind of sketch edit: each lands with the result
  // its kind promises (what it made goes, what it held is free, a scaled sketch returns to its drawn size, a delete
  // brings entities back under their own ids, a value edit keeps a dimension that scaled nothing unscaled); fails_when=a retract or
  // amend of one kind is refused, renumbers or leaves the sketch inconsistent; why_new=pre-landing review pass 2
  // (state machines: untested cells); seam=none; no_claim=refusals for renumbering (the "editing" tests).
  for (const [name, row] of rows) it(name, row);
});

/** Sketch edits whose params are all optional, so a bare {} is a call that lands. */
const ALL_OPTIONAL: ReadonlySet<string> = new Set(["sketch.auto_constrain"]);

describe("hostile params", () => {
  // Value: protects=the guide's §10 hostile-params pattern over every sketch edit: each key alone with null, ±1e308,
  // an expression, an unbalanced string, [] and {}, and the bare value as params, on a sketch with a rectangle, comes
  // back as a typed refusal (or lands), never a throw and never Internal; fails_when=an evaluator path throws past the
  // RangeError guard or a bound is missing; why_new=the sketch vocabulary is new; seam=none; no_claim=the rest of the
  // catalogue (each unit adds its commands as it lands).
  it("never throws and never answers Internal", () => {
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 10] }, meta(ops, "outline")));
    const hostile: unknown[] = [null, 1e308, -1e308, "1/0", "((((((((((1", [], {}];
    for (const [cmd, keys] of Object.entries(SKETCH_EDIT_KEYS) as [SketchEditCommand, readonly string[]][]) {
      for (const key of keys) {
        for (const v of hostile) {
          const r = ops.execute(cmd, { [key]: v }, meta(ops, `hostile ${cmd} ${key}`));
          if (!r.ok) expect(r.error.code, `${cmd} {${key}: ${JSON.stringify(v)}}`).not.toBe("Internal");
        }
      }
      for (const v of hostile) {
        const r = ops.execute(cmd, v as Record<string, unknown>, meta(ops, `bare ${cmd}`));
        // A command whose params are all optional takes {} (AutoConstrain with its defaults, as its ribbon button sends).
        if (ALL_OPTIONAL.has(cmd) && JSON.stringify(v) === "{}") continue;
        expect(r.ok, `${cmd} bare ${JSON.stringify(v)}`).toBe(false);
        if (!r.ok) expect(r.error.code).toBe("BadParams");
      }
    }
    expect(view(ops).report.status).toBe("ok"); // nothing hostile landed in a way that broke the sketch
  });
});

describe("an axis distance driven to zero and back (upstream #15766)", () => {
  it("keeps its point on the side it was drawn on", () => {
    // Upstream stored the solved sketch, so a vertical distance at zero forgot which side the point was on and the next
    // value opened it on the mirrored side. NuoCAD replays every amend from the drawn positions, so the side is kept.
    const ops = new PilotCadOps(kernel, solver);
    sketchOn(ops);
    must(ops.sketch.point({ point: [-10, -5] }, meta(ops, "a pin")));
    must(ops.sketch.dimension({ entities: ["origin", "p1"], type: "horizontal", value: 10 }, meta(ops, "10 to the left")));
    const dy = must(ops.sketch.dimension({ entities: ["origin", "p1"], type: "vertical", value: 5 }, meta(ops, "5 below")));
    must(ops.amend(dy.feature!, { entities: ["origin", "p1"], type: "vertical", value: 0 }, meta(ops, "level with the origin")));
    expectClose(pos(ops, "p1"), [-10, 0], 1e-6);
    must(ops.amend(dy.feature!, { entities: ["origin", "p1"], type: "vertical", value: 5 }, meta(ops, "5 again")));
    expectClose(pos(ops, "p1"), [-10, -5], 1e-6);
  });
});
