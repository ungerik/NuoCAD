// solid.combine and solid.extrude's join, cut and intersect (upstream crates/engine/src/cmd/features.rs combine and
// extrude_from, crates/doc/src/eval.rs Combine and apply_traced_with, at 54dafd856a4ca349dfce7ece7446447405a3a761), called
// through PilotCadOps as an agent calls them. The volumes are oracle 13's analytic values (tests/oracle/13-combine-join):
// box [0,40]² × [0,20] and a cylinder r 12 at (40, 20), z 0..40, half of it inside the box below z 20.

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import { box, kernel, meta, must, refused, solver } from "./support.js";

const HALF_IN = (Math.PI * 144 * 20) / 2; // the cylinder's half inside the box
const BOX = 40 * 40 * 20;
const CYL = Math.PI * 144 * 40;
const JOIN = 45571.68026350791; // oracle 13
const REL = 1e-6;

const close = (got: number, want: number) => expect(Math.abs(got - want)).toBeLessThanOrEqual(REL * Math.max(1, Math.abs(want)));

/** Oracle 13's two bodies: A (the box) and B (the cylinder, at `center`), each a new body. */
function twoBodies(center: [number, number] = [40, 20]) {
  const ops = new PilotCadOps(kernel, solver);
  const a = box(ops, { p1: [40, 40], distance: 20, name: "A" }).extrude;
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "the cylinder's sketch")));
  must(ops.sketch.circleCenter({ center, radius: 12 }, meta(ops, "the cylinder")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  const b = must(ops.solid.extrude({ distance: 40, name: "B" }, meta(ops, "the cylinder body")));
  return { ops, a, b };
}

/** The op entry of a step as the log holds it. */
const decidedOf = (ops: PilotCadOps, step: string) => ops.entries().map((e) => e.entry).find((e) => e.kind === "op" && e.stepId === step);

const volumes = (ops: PilotCadOps) => Object.fromEntries(ops.getState().bodies.map((b) => [b.name, b.measures.volume_mm3]));

describe("solid.combine", () => {
  // Value: protects=a combine join fuses the tool into the target, removes the tool, and names each face after the body it
  // came from (its maker step, as upstream's F<feature>:<role>); fails_when=the tool body stays, the fuse leaves split faces
  // (9 faces is oracle 13's count), or a role loses its body; why_new=no command combined bodies; seam=GeometryKernel.boolean
  // and replay's combine; no_claim=the edge names beyond being unique.
  it("joins the tools into the target, removes them, and names the faces by their bodies", () => {
    const { ops, a, b } = twoBodies();
    const r = must(ops.solid.combine({ target: "A", tools: ["B"], operation: "join" }, meta(ops, "join")));
    expect(r.evaluation.status).toBe("ok");
    expect(r).toMatchObject({ name: "A", changed_bodies: ["A"], removed_bodies: ["B"], created_bodies: [] });
    expect(Object.keys(volumes(ops))).toEqual(["A"]);
    close(volumes(ops)["A"]!, JOIN);
    expect(r.faces!.map((f) => f.role).sort()).toEqual([`${a.feature}:bottom`, `${a.feature}:side:l1`, `${a.feature}:side:l2`, `${a.feature}:side:l2#2`, `${a.feature}:side:l3`, `${a.feature}:side:l4`, `${a.feature}:top`, `${b.feature}:side:c1`, `${b.feature}:top`].sort());
    expect(new Set(r.edges!.map((e) => e.role)).size).toBe(r.edges!.length);
  });

  // Value: protects=upstream's cut, intersect and keep_tools: cut subtracts, intersect keeps the overlap, keep_tools leaves
  // the tools as they were; fails_when=an operation maps to the wrong OCCT builder or keep_tools is ignored;
  // why_new=the join above is one of three operations; seam=replay's combine; no_claim=none beyond protects.
  it("cuts, intersects, and keeps the tools when asked", () => {
    const cut = twoBodies().ops;
    must(cut.solid.combine({ target: "A", tools: ["B"], operation: "cut" }, meta(cut, "cut")));
    close(volumes(cut)["A"]!, BOX - HALF_IN);
    const common = twoBodies().ops;
    const kept = must(common.solid.combine({ target: "A", tools: ["B"], operation: "intersect", keep_tools: true }, meta(common, "intersect")));
    expect(kept.removed_bodies).toEqual([]);
    close(volumes(common)["A"]!, HALF_IN);
    close(volumes(common)["B"]!, CYL);
  });

  // Value: protects=the owner's rule that references survive renames: a combine binds its bodies by the steps that made them
  // (decided.target, decided.tools), so renaming the target's extrude keeps the combine, and an amend of an earlier step
  // replays it on the new shape, as does a fresh replay of the log; fails_when=the combine reads bodies by name only (the
  // rename fails it) or keeps the old shape (memo keyed without its inputs); why_new=no step named another's body;
  // seam=cadops combineDecision, replay namedBody, PilotCadOps.fromEntries; no_claim=upstream, which binds by name.
  it("follows its bodies through a rename and an amend, and replays from the log", () => {
    const { ops, a } = twoBodies();
    const c = must(ops.solid.combine({ target: "A", tools: ["B"] }, meta(ops, "join")));
    expect(decidedOf(ops, c.feature)).toMatchObject({ decided: { target: a.feature } });
    must(ops.amend(a.feature, { name: "Base" }, meta(ops, "rename")));
    expect(ops.getState().steps.find((s) => s.stepId === c.feature)!.status).toBe("ok");
    expect(Object.keys(volumes(ops))).toEqual(["Base"]);
    must(ops.amend(a.feature, { distance: 10 }, meta(ops, "thinner box")));
    // Box 40 × 40 × 10 and the cylinder: its half inside the box is 10 tall now.
    const want = 40 * 40 * 10 + CYL - (Math.PI * 144 * 10) / 2;
    close(volumes(ops)["Base"]!, want);
    const fresh = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry));
    expect(Object.keys(volumes(fresh))).toEqual(["Base"]);
    close(volumes(fresh)["Base"]!, want);
  });

  // Value: protects=a body a combine consumed is gone: a later fillet on the tool's own edges fails naming the step that
  // removed it, instead of rounding the old tool back into the design; fails_when=the fillet falls back to the tool's old
  // shape (the body reappears); why_new=bodies were never removed; seam=replay's fillet; no_claim=a fillet on the combine's
  // edges (the next test).
  it("refuses to round a tool it consumed, and rounds the result's edges", () => {
    const { ops, b } = twoBodies();
    const c = must(ops.solid.combine({ target: "A", tools: ["B"] }, meta(ops, "join")));
    const gone = must(ops.solid.fillet({ edges: [{ step: b.feature, role: "side:c1|top" }], radius: 1 }, meta(ops, "round the tool")));
    expect(gone.evaluation.status).toBe("failed");
    expect(gone.evaluation.error!.what).toMatch(/B is gone/);
    must(ops.edit.undo(meta(ops, "undo")));
    const top = c.edges!.find((e) => e.role === `${b.feature}:side:c1|${b.feature}:top`)!;
    const r = must(ops.solid.fillet({ edges: [{ step: c.feature, role: top.role }], radius: 1 }, meta(ops, "round the result")));
    expect(r.evaluation.status).toBe("ok");
    expect(volumes(ops)["A"]!).toBeLessThan(JOIN);
  });

  // Value: protects=the typed refusals of a combine: a target among its tools, a tool named twice, a body that does not
  // exist, an unknown operation, an offset (not ported), and an empty intersection (a failed step, as upstream's error);
  // fails_when=a refusal lands a step, or an empty intersection removes the target; why_new=new command;
  // seam=paramsError, combineBodiesError, replay's combine; no_claim=hostile values (hostile-params.test.ts).
  it("refuses what upstream refuses", () => {
    const { ops } = twoBodies();
    expect(refused(ops.solid.combine({ target: "A", tools: ["A"] }, meta(ops, "self")), "BadParams").context["pointer"]).toBe("/tools");
    expect(refused(ops.solid.combine({ target: "A", tools: ["B", "B"] }, meta(ops, "twice")), "BadParams").context["pointer"]).toBe("/tools");
    expect(refused(ops.solid.combine({ target: "A", tools: ["Nope"] }, meta(ops, "missing")), "BadParams").context["pointer"]).toBe("/tools/0");
    expect(refused(ops.solid.combine({ target: "A", tools: ["B"], operation: "new" as "join" }, meta(ops, "new")), "BadParams").context["pointer"]).toBe("/operation");
    expect(refused(ops.execute("solid.combine", { target: "A", tools: ["B"], operation: "cut", offset: 1 }, meta(ops, "offset")), "BadParams").context["pointer"]).toBe("/offset");
    expect(ops.getState().steps.filter((s) => s.command === "solid.combine")).toEqual([]);
    // B far from A: their intersection is empty.
    const apart = twoBodies([200, 20]).ops;
    const empty = must(apart.solid.combine({ target: "A", tools: ["B"], operation: "intersect" }, meta(apart, "nothing in common now")));
    expect(empty.evaluation.status).toBe("failed");
    expect(empty.evaluation.error!.what).toMatch(/the intersection is empty: nothing of `A` would remain; check that the tool bodies overlap the body/);
  });
});

describe("solid.extrude join, cut and intersect", () => {
  // Value: protects=upstream's default target for a join from a sketch on a body's face: that body, recorded when the step
  // lands (decided.targets), so the boss joins the plate and no new body appears; fails_when=the join makes a body of its
  // own or joins every body; why_new=extrude made new bodies only; seam=cadops targetsDecision, replay extrudeScope;
  // no_claim=bodies hidden in the UI (upstream skips hidden ones; NuoCAD's hiding is the UI's alone).
  it("joins the body its sketch is on, and names the boss's faces as its own", () => {
    const ops = new PilotCadOps(kernel, solver);
    const plate = box(ops, { p1: [40, 40], distance: 20, name: "Plate" }).extrude;
    must(ops.sketch.create({ plane: { face: { step: plate.feature, role: "top" } } }, meta(ops, "on the top")));
    must(ops.sketch.circleCenter({ center: [20, 20], radius: 5 }, meta(ops, "boss")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const j = must(ops.solid.extrude({ distance: 10, operation: "join" }, meta(ops, "boss")));
    expect(j).toMatchObject({ name: "Plate", changed_bodies: ["Plate"], created_bodies: [] });
    expect(decidedOf(ops, j.feature)).toMatchObject({ decided: { targets: [plate.feature] } });
    close(volumes(ops)["Plate"]!, BOX + Math.PI * 25 * 10);
    expect(j.faces!.map((f) => f.role)).toEqual(expect.arrayContaining(["top", "side:c1", `${plate.feature}:top`, `${plate.feature}:bottom`]));
  });

  // Value: protects=upstream's all_bodies_touched (31ad5114b8, the Extrude window's All): with no targets a join from a face
  // sketch takes no face default, records no targets, and joins every body the tool touches; fails_when=the face default
  // still applies (B stays apart) or the key is recorded as a target; why_new=new key at 0d753a90; seam=cadops
  // targetsDecision, replay extrudeScope; no_claim=hidden bodies (NuoCAD's scope has none).
  it("with all_bodies_touched, joins every body the tool touches instead of the face's body", () => {
    const { ops, a } = twoBodies();
    must(ops.sketch.create({ plane: { face: { step: a.feature, role: "top" } } }, meta(ops, "on A's top")));
    must(ops.sketch.rectangleTwoPoint({ p0: [30, 10], p1: [50, 30] }, meta(ops, "over B too")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    // Square [30,50]x[10,30] and B's circle r 12 at (40,20): the circle less the four segments past x or y = ±10.
    const overlap = Math.PI * 144 - 4 * (144 * Math.acos(10 / 12) - 10 * Math.sqrt(44));
    const face = must(ops.solid.extrude({ distance: 5, operation: "join" }, meta(ops, "the face's body only")));
    expect(face).toMatchObject({ changed_bodies: ["A"], removed_bodies: [] });
    expect(decidedOf(ops, face.feature)).toMatchObject({ decided: { targets: [a.feature] } });
    must(ops.edit.undo(meta(ops, "undo")));
    const all = must(ops.solid.extrude({ distance: 5, operation: "join", all_bodies_touched: true }, meta(ops, "every body it touches")));
    expect(all).toMatchObject({ name: "A", changed_bodies: ["A"], removed_bodies: ["B"] });
    expect((decidedOf(ops, all.feature) as { decided?: Record<string, unknown> }).decided?.["targets"]).toBeUndefined();
    close(volumes(ops)["A"]!, JOIN + 20 * 20 * 5 - 5 * overlap);
    expect(refused(ops.solid.extrude({ distance: 5, operation: "join", all_bodies_touched: "yes" as unknown as boolean }, meta(ops, "bad")), "BadParams").context["pointer"]).toBe("/all_bodies_touched");
  });

  // Value: protects=a cut with no targets cuts every body before it (upstream's default scope), and with targets only those;
  // a cut that removes a whole body removes it; fails_when=a cut makes a body, cuts a body it does not name, or leaves an
  // empty body; why_new=extrude never removed material; seam=replay applyTool; no_claim=upstream's hidden-body and
  // component scopes (not ported).
  it("cuts every body before it, or the ones it names, and removes what it cuts away", () => {
    const { ops } = twoBodies();
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a block over B")));
    must(ops.sketch.rectangleTwoPoint({ p0: [20, 0], p1: [60, 40] }, meta(ops, "all of B, half of A")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const named = must(ops.solid.extrude({ distance: 50, operation: "cut", targets: ["B"] }, meta(ops, "cut B only")));
    expect(named).toMatchObject({ changed_bodies: [], removed_bodies: ["B"] });
    close(volumes(ops)["A"]!, BOX);
    must(ops.amend(named.feature, { targets: null }, meta(ops, "cut both")));
    expect(Object.keys(volumes(ops))).toEqual(["A"]);
    close(volumes(ops)["A"]!, BOX - 20 * 40 * 20);
  });

  // Value: protects=an intersect keeps of each target what lies in the tool, removes a body of its default scope it misses,
  // and fails on a named target it misses (upstream's "empty intersection"); fails_when=a missed body stays whole or a named
  // miss passes silently; why_new=new operation; seam=replay applyTool; no_claim=none beyond protects.
  it("intersects, removing what it misses unless named", () => {
    const { ops } = twoBodies();
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "window")));
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [10, 10] }, meta(ops, "a corner of A only")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const r = must(ops.solid.extrude({ distance: 5, operation: "intersect" }, meta(ops, "keep the corner")));
    expect(r).toMatchObject({ changed_bodies: ["A"], removed_bodies: ["B"] });
    close(volumes(ops)["A"]!, 10 * 10 * 5);
    must(ops.edit.undo(meta(ops, "undo")));
    const miss = must(ops.solid.extrude({ distance: 5, operation: "intersect", targets: ["B"] }, meta(ops, "B is not there")));
    expect(miss.evaluation.status).toBe("failed");
    expect(miss.evaluation.error!.what).toMatch(/the intersection is empty: nothing of `B` would remain; check that the profile overlaps the body/);
  });

  // Value: protects=a cut that removes nothing says so, as upstream's (#9969 for an extrude, c59170af69 #29774 for a combine),
  // and lands; the empty intersection's refusal reads as upstream's empty_intersection; fails_when=a cut clear of the body
  // passes without a word, or one that removes material warns; why_new=upstream had the warnings at the pins the booleans
  // port read (the extrude's) and moved to (the combine's); seam=replay applyTool and combine, sameVolume; no_claim=a cut
  // that removes less than 1e-9 of a body (upstream measures exact volumes to 1e-12).
  it("warns when a cut removes no material", () => {
    const { ops } = twoBodies([100, 20]); // B clear of A
    const combined = must(ops.solid.combine({ target: "A", tools: ["B"], operation: "cut" }, meta(ops, "cut nothing")));
    expect(combined.evaluation.status).toBe("ok");
    expect(combined.warnings).toContain("the cut removes no material; check that the tool bodies overlap `A`");
    close(volumes(ops)["A"]!, BOX);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "beside A")));
    must(ops.sketch.rectangleTwoPoint({ p0: [50, 0], p1: [60, 10] }, meta(ops, "clear of A")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const beside = must(ops.solid.extrude({ distance: 5, operation: "cut" }, meta(ops, "cut beside")));
    expect(beside.evaluation.status).toBe("ok");
    expect(beside.warnings).toContain("the cut removes no material; check where its profile lies, the direction and the distance");
    close(volumes(ops)["A"]!, BOX);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "in A")));
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [10, 10] }, meta(ops, "a corner of A")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const into = must(ops.solid.extrude({ distance: 5, operation: "cut" }, meta(ops, "cut the corner")));
    expect(into.warnings.filter((w) => w.includes("removes no material"))).toEqual([]);
    close(volumes(ops)["A"]!, BOX - 10 * 10 * 5);
  });

  // Value: protects=a join of several targets joins those the tool meets into the first and removes the others (upstream
  // apply_traced_with), and a join that leaves pieces warns that NuoCAD keeps them as one body; fails_when=a met target
  // stays apart, or the pieces pass without a word; why_new=new operation; seam=replay applyTool, StepResult.warning;
  // no_claim=upstream's touching: separate (not ported: refused).
  it("joins every target it meets into the first, and warns of pieces", () => {
    const { ops } = twoBodies();
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "apart")));
    must(ops.sketch.rectangleTwoPoint({ p0: [100, 0], p1: [110, 10] }, meta(ops, "far away")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const apart = must(ops.solid.extrude({ distance: 5, operation: "join", targets: ["A"] }, meta(ops, "a piece apart")));
    expect(apart.warnings[0]).toMatch(/A is 2 pieces/);
    close(volumes(ops)["A"]!, BOX + 10 * 10 * 5);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "bridge")));
    must(ops.sketch.rectangleTwoPoint({ p0: [30, 5], p1: [105, 35] }, meta(ops, "over A and B to the piece")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const bridge = must(ops.solid.extrude({ distance: 5, operation: "join", targets: ["B", "A"] }, meta(ops, "join all")));
    expect(bridge).toMatchObject({ name: "B", changed_bodies: ["B"], removed_bodies: ["A"] });
    expect(bridge.warnings).toEqual([]);
    expect(Object.keys(volumes(ops))).toEqual(["B"]);
  });

  // Value: protects=the typed refusals of the new keys: targets on a new body, auto, touching: separate, a cut with no body
  // in the design, an unknown target; fails_when=a refusal lands a step; why_new=new keys; seam=paramsError, the extrude
  // method; no_claim=hostile values (hostile-params.test.ts).
  it("refuses what it does not port", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "s")));
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [10, 10] }, meta(ops, "r")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    refused(ops.solid.extrude({ distance: 5, operation: "cut" }, meta(ops, "nothing to cut")), "Disabled");
    // A join with nothing to join makes a body, named as a new one.
    const made = must(ops.solid.extrude({ distance: 5, operation: "join" }, meta(ops, "first body")));
    expect(made).toMatchObject({ name: "Body1", created_bodies: ["Body1"] });
    expect(refused(ops.solid.extrude({ distance: 5, targets: ["Body1"] }, meta(ops, "new with targets")), "BadParams").context["pointer"]).toBe("/targets");
    expect(refused(ops.execute("solid.extrude", { distance: 5, operation: "auto" }, meta(ops, "auto")), "BadParams").context["pointer"]).toBe("/operation");
    expect(refused(ops.execute("solid.extrude", { distance: 5, operation: "join", touching: "separate" }, meta(ops, "separate")), "BadParams").context["pointer"]).toBe("/touching");
    expect(refused(ops.solid.extrude({ distance: 5, operation: "cut", targets: ["Nope"] }, meta(ops, "unknown")), "BadParams").context["pointer"]).toBe("/targets/0");
  });
});
