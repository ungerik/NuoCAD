// solid.combine and solid.extrude's join, cut and intersect (upstream crates/engine/src/cmd/features.rs combine and
// extrude_from, crates/doc/src/eval.rs Combine and apply_traced_with, at 54dafd856a4ca349dfce7ece7446447405a3a761), called
// through PilotCadOps as an agent calls them. The volumes are oracle 13's analytic values (tests/oracle/13-combine-join):
// box [0,40]² × [0,20] and a cylinder r 12 at (40, 20), z 0..40, half of it inside the box below z 20.

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import type { GeometryKernel } from "../src/kernel/types.js";
import { box, kernel, kernelReads, meta, must, refused, solver } from "./support.js";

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

  // Upstream's records (model.threads) at 0b976da3: a tool that is used up leaves its threads where they were, a cut's too,
  // under the name it had. Here they are the target's, those whose wall it has.
  it("keeps the threads of the tools a join or an intersect uses up", () => {
    const threads = (operation: "join" | "cut" | "intersect", x: number, more: { keep_tools?: boolean; modeled?: boolean; a?: number; twice?: boolean } = {}) => {
      const ops = new PilotCadOps(kernel, solver);
      const run = (command: string, params: Record<string, unknown>) => must(ops.execute(command, params, meta(ops, command)));
      const tap = (at: number, name: string) => run("solid.hole", { position: [at, 10, 10], direction: [0, 0, -1], thread: "M6x1", targets: [name], ...(more.modeled ? { modeled: true } : {}) });
      run("solid.box", { length: more.a ?? 20, width: 20, height: 10, corner: [0, 0, 0], name: "A" });
      if (!more.a) tap(10, "A");
      run("solid.box", { length: 20, width: 20, height: 10, corner: [x, 0, 0], name: "B" });
      tap(x + 10, "B");
      run("solid.combine", { target: "A", tools: ["B"], operation, ...(more.keep_tools ? { keep_tools: true } : {}) });
      return (ops.getState().threads ?? []).map((t) => [t.body, Math.round(t.axis_point[0])]);
    };
    expect(threads("join", 20)).toEqual([["A", 10], ["A", 30]]);
    expect(threads("join", 20, { modeled: true })).toEqual([["A", 10], ["A", 30]]);
    expect(threads("join", 20, { keep_tools: true })).toEqual([["A", 10], ["B", 30]]);
    expect(threads("join", 0)).toEqual([["A", 10]]); // one hole, tapped the same in both
    expect(threads("intersect", 10, { a: 40 })).toEqual([["A", 20]]);
    expect(threads("cut", 10, { a: 40 })).toEqual([]);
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
  it("joins the body its sketch is on, and names the boss's faces by the plate and the join", () => {
    const ops = new PilotCadOps(kernel, solver);
    const plate = box(ops, { p1: [40, 40], distance: 20, name: "Plate" }).extrude;
    must(ops.sketch.create({ plane: { face: { step: plate.feature, role: "top" } } }, meta(ops, "on the top")));
    must(ops.sketch.circleCenter({ center: [20, 20], radius: 5 }, meta(ops, "boss")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const j = must(ops.solid.extrude({ distance: 10, operation: "join" }, meta(ops, "boss")));
    expect(j).toMatchObject({ name: "Plate", changed_bodies: ["Plate"], created_bodies: [] });
    expect(decidedOf(ops, j.feature)).toMatchObject({ decided: { targets: [plate.feature] } });
    close(volumes(ops)["Plate"]!, BOX + Math.PI * 25 * 10);
    expect(j.faces!.map((f) => f.role)).toEqual(expect.arrayContaining([`${plate.feature}:${j.feature}:top`, `${plate.feature}:${j.feature}:side:c1`, `${plate.feature}:top`, `${plate.feature}:bottom`]));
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

  // Upstream eval_cost_tests.rs 8386 ("thread on absorbed B must move to A").
  it("gives the threads of a body it joins to another to that one", () => {
    const ops = new PilotCadOps(kernel, solver);
    const run = (command: string, params: Record<string, unknown>) => must(ops.execute(command, params, meta(ops, command)));
    const block = (name: string, x: number) => {
      run("solid.box", { length: 20, width: 20, height: 10, corner: [x, 0, 0], name });
      run("solid.hole", { position: [x + 10, 10, 10], direction: [0, 0, -1], thread: "M6x1", targets: [name] });
    };
    const threads = () => ops.getState().threads!.map((t) => [t.body, t.axis_point.map(Math.round)[0]]);
    block("A", 0);
    block("B", 30);
    const bridge = run("solid.box", { length: 14, width: 4, height: 4, corner: [18, 1, 1], operation: "join" });
    expect(ops.getState().bodies.map((b) => b.name)).toEqual(["A"]);
    expect(threads()).toEqual([["A", 10], ["A", 40]]);
    must(ops.amend(bridge.feature, { length: 6 }, meta(ops, "too short to reach B")));
    expect(threads()).toEqual([["A", 10], ["B", 40]]);
    must(ops.edit.undo(meta(ops, "back")));
    expect(threads()).toEqual([["A", 10], ["A", 40]]);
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

  // Upstream a_join_wholly_inside_the_body_says_it_adds_no_material (#34754): `Base` is a 10 mm cube at the origin and the
  // material a 4 mm square or cube, inside it or standing 3 mm out of its top.
  it.each(["solid.box", "solid.cylinder", "solid.extrude", "solid.combine"])("says that a %s wholly inside the body adds no material", (command) => {
    for (const inside of [true, false]) {
      const ops = new PilotCadOps(kernel, solver);
      const run = (id: string, params: Record<string, unknown>) => must(ops.execute(id, params, meta(ops, id)));
      run("solid.box", { length: 10, width: 10, height: 10, name: "Base" });
      const z = inside ? 3 : 7;
      let params: Record<string, unknown>;
      if (command === "solid.box") params = { corner: [3, 3, z], length: 4, width: 4, height: 4, operation: "join" };
      else if (command === "solid.cylinder") params = { base: [5, 5, z], radius: 2, height: 4, operation: "join" };
      else if (command === "solid.extrude") {
        must(ops.sketch.create({ plane: { origin: [0, 0, z], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "a square")));
        must(ops.sketch.rectangleTwoPoint({ p0: [3, 3], p1: [7, 7] }, meta(ops, "a square")));
        must(ops.sketch.finish({}, meta(ops, "done")));
        params = { distance: 4, operation: "join" };
      } else {
        run("solid.box", { corner: [3, 3, z], length: 4, width: 4, height: 4, name: "Tool" });
        params = { target: "Base", tools: ["Tool"], operation: "join", keep_tools: true };
      }
      const said = run(command, params).warnings;
      const check = command === "solid.extrude" ? "check where its profile lies, the direction and the distance" : "check where it lies, the direction and the size";
      expect(said).toEqual(inside ? [`the join adds no material: what it builds lies inside \`Base\` already; ${check}`] : []);
      if (inside) close(volumes(ops)["Base"]!, 1000);
      else expect(volumes(ops)["Base"]!).toBeGreaterThan(1000);
    }
  });

  // An extrude pushed down from the body's own top shares faces with it, and still adds nothing (upstream
  // inward_face_joins_preserve_the_existing_box).
  it("says that a join pushed into the face it starts on adds no material", () => {
    const ops = new PilotCadOps(kernel, solver);
    const plate = box(ops, { p1: [40, 40], distance: 20, name: "Plate" }).extrude;
    must(ops.sketch.create({ plane: { face: { step: plate.feature, role: "top" } } }, meta(ops, "on the top")));
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [10, 10] }, meta(ops, "at its corner")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const r = must(ops.solid.extrude({ distance: 5, direction: "negative", operation: "join" }, meta(ops, "the wrong way")));
    expect(r.warnings).toEqual(["the join adds no material: what it builds lies inside `Plate` already; check where its profile lies, the direction and the distance"]);
  });

  // Upstream a_combine_cut_that_takes_the_whole_target_says_so (#34736), and note_cut_removed for an extrude, a basic solid
  // and a hole wider than the part (#10702).
  it("says which bodies a cut takes away whole", () => {
    for (const keep_tools of [false, true]) {
      const ops = new PilotCadOps(kernel, solver);
      must(ops.execute("solid.box", { corner: [2, 2, 2], length: 4, width: 4, height: 4, name: "Small" }, meta(ops, "small")));
      must(ops.execute("solid.box", { length: 10, width: 10, height: 10, name: "Big" }, meta(ops, "big")));
      const r = must(ops.solid.combine({ target: "Small", tools: ["Big"], operation: "cut", keep_tools }, meta(ops, "cut all of it")));
      expect(r.warnings).toEqual(["the cut removes all of `Small`"]);
      expect(Object.keys(volumes(ops))).toEqual(keep_tools ? ["Big"] : []);
    }
    const { ops } = twoBodies([100, 20]);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "over B and a part of A")));
    must(ops.sketch.rectangleTwoPoint({ p0: [30, 0], p1: [120, 40] }, meta(ops, "over B and a part of A")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const cut = must(ops.solid.extrude({ distance: 50, operation: "cut" }, meta(ops, "cut both")));
    expect(cut.warnings).toEqual(["the cut removes all of `B`"]);
    const box2 = must(ops.execute("solid.box", { corner: [-1, -1, -1], length: 50, width: 50, height: 50, operation: "cut" }, meta(ops, "cut the rest")));
    expect(box2.warnings).toEqual(["the cut removes all of `A`"]);
  });

  // Upstream extruding_a_profile_with_no_area_warns (#34705), its 70 mm triangle as the solver would leave it.
  it("warns of a profile with next to no area, and not of a thin strip or a real triangle", () => {
    const warned = (draw: (ops: PilotCadOps) => void, params: Record<string, unknown> = {}) => {
      const ops = new PilotCadOps(kernel, solver);
      must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
      draw(ops);
      must(ops.sketch.finish({}, meta(ops, "done")));
      return must(ops.execute("solid.extrude", { distance: 10, name: "A", ...params }, meta(ops, "extrude"))).warnings.filter((w) => w.includes("next to no area"));
    };
    const triangle = (tip: [number, number]) => (ops: PilotCadOps) => void must(ops.sketch.line({ points: [[0, 0], [70, 0], tip], closed: true }, meta(ops, "a triangle")));
    const NOTE = "A profile of the sketch has next to no area (its sides lie almost on a line), so the extrude makes only a sliver of it. Check the sketch's dimensions: the two shorter sides of a triangle must add up to more than the longest side.";
    expect(warned(triangle([40, 0.0004]))).toEqual([NOTE]);
    for (const profiles of ["all", [0]]) expect(warned(triangle([40, 0.0004]), { profiles })).toEqual([NOTE]);
    expect(warned(triangle([40, 5]))).toEqual([]);
    expect(warned((ops) => void must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [1000, 0.01] }, meta(ops, "a strip"))))).toEqual([]);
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
    expect(apart.warnings[0]).toBe("the joined piece doesn't touch `A`, so `A` is now in 2 separate pieces (New Body makes it a body of its own)");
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

describe("booleans after review", () => {
  /** A rectangle sketched on XY, finished. */
  const rectOnXY = (ops: PilotCadOps, p0: [number, number], p1: [number, number]) => {
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    must(ops.sketch.rectangleTwoPoint({ p0, p1 }, meta(ops, "a rectangle")));
    must(ops.sketch.finish({}, meta(ops, "done")));
  };

  // Value: protects=a face a join added keeps a name of its own through a later combine: the tool's faces are named by the
  // body and the extrude (`<body maker>:<extrude>:<role>`), so the combine cannot give the boss's top the plate's top's
  // name; fails_when=two faces of the combined body share a role (a reference to one picks the other); why_new=/code-review
  // finding (a tool's bare roles were qualified by the body's maker at the next boolean, colliding with the body's own);
  // seam=replay applyTool toolOn and roled; no_claim=edge names beyond being unique.
  it("keeps every face's name unique through a join and then a combine", () => {
    const { ops, a, b } = twoBodies([100, 20]);
    must(ops.sketch.create({ plane: { face: { step: a.feature, role: "top" } } }, meta(ops, "on A's top")));
    must(ops.sketch.circleCenter({ center: [10, 10], radius: 4 }, meta(ops, "boss")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const j = must(ops.solid.extrude({ distance: 5, operation: "join" }, meta(ops, "boss")));
    must(ops.edit.undo(meta(ops, "undo")));
    must(ops.edit.redo(meta(ops, "redo")));
    const c = must(ops.solid.combine({ target: "A", tools: ["B"], operation: "join", keep_tools: false }, meta(ops, "join B")));
    const roles = c.faces!.map((f) => f.role);
    expect(new Set(roles).size).toBe(roles.length);
    expect(roles).toEqual(expect.arrayContaining([`${a.feature}:top`, `${a.feature}:${j.feature}:top`, `${b.feature}:top`]));
    expect(new Set(c.edges!.map((e) => e.role)).size).toBe(c.edges!.length);
  });

  // Value: protects=a cut across two bodies names each pocket's faces by its own body, and a reference to B's pocket (a
  // fillet's edge, a sketch's face) reaches B, not the step's first body; fails_when=the step's references see only A's
  // faces (B's pocket is "no longer on A"), or a join from a sketch on B's pocket records A as its target;
  // why_new=/code-review finding (StepResult.topology held only the primary body's); seam=replay stepParts and partOf,
  // links built, cadops targetsDecision; no_claim=the UI's picking (runtime refsOf takes the body's part).
  it("names a cut's pockets on each body, and references reach the body they name", () => {
    const { ops, a, b } = twoBodies();
    rectOnXY(ops, [30, 0], [60, 40]);
    const cut = must(ops.solid.extrude({ distance: 10, operation: "cut" }, meta(ops, "notch both")));
    expect(cut).toMatchObject({ name: "A", changed_bodies: ["A", "B"] });
    const roles = cut.faces!.map((f) => f.role);
    expect(new Set(roles).size).toBe(roles.length);
    expect(roles).toEqual(expect.arrayContaining([`${a.feature}:${cut.feature}:top`, `${b.feature}:${cut.feature}:top`]));
    const step = ops.getState().steps.find((s) => s.stepId === cut.feature)!;
    expect(step.bodies!.map((x) => [x.name, x.maker])).toEqual([["A", a.feature], ["B", b.feature]]);
    const before = volumes(ops);
    const edge = cut.edges!.find((e) => e.role.includes(`${b.feature}:${cut.feature}:top`) && e.role.split("|").every((r) => r.startsWith(b.feature)))!;
    const f = must(ops.solid.fillet({ edges: [{ step: cut.feature, role: edge.role }], radius: 1 }, meta(ops, "round B's pocket")));
    expect(f).toMatchObject({ name: "B", changed_bodies: ["B"] });
    expect(f.evaluation.status).toBe("ok");
    expect(volumes(ops)["A"]).toBe(before["A"]);
    expect(volumes(ops)["B"]).not.toBe(before["B"]);
    must(ops.edit.undo(meta(ops, "no fillet")));
    const s = must(ops.sketch.create({ plane: { face: { step: cut.feature, role: `${b.feature}:${cut.feature}:top` } } }, meta(ops, "on B's pocket")));
    expect(ops.getState().steps.find((x) => x.stepId === s.feature)!.status).toBe("ok");
    must(ops.sketch.circleCenter({ center: [0, 0], radius: 1 }, meta(ops, "a pin")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const pin = must(ops.solid.extrude({ distance: 2, operation: "join" }, meta(ops, "the pin")));
    expect(decidedOf(ops, pin.feature)).toMatchObject({ decided: { targets: [b.feature] } });
  });

  // Value: protects=Edit Extrude's operation switch keeps the name rules of the typed call: New Body gets a fresh name, a
  // cut drops the name the step held (it makes no body), and a name sent with a cut is refused; fails_when=New Body lands
  // an unnamed body or a cut keeps holding a name; why_new=/code-review findings (an amend to New Body left the body
  // unnamed; a cut held a name nothing used); seam=cadops extrudeAmendName, extrudeMayName, paramsError; no_claim=the
  // Edit dialog (it sends the operation as the amend's params).
  it("names a body when Edit Extrude switches to New Body, and drops the name when it switches away", () => {
    const { ops } = twoBodies();
    rectOnXY(ops, [0, 0], [10, 10]);
    const cut = must(ops.solid.extrude({ distance: 5, operation: "cut" }, meta(ops, "a corner")));
    must(ops.amend(cut.feature, { operation: "new" }, meta(ops, "a body instead")));
    expect(Object.keys(volumes(ops)).sort()).toEqual(["A", "B", "Body1"]);
    must(ops.amend(cut.feature, { operation: "cut", targets: ["A"] }, meta(ops, "cut A again")));
    expect(Object.keys(volumes(ops)).sort()).toEqual(["A", "B"]);
    const last = ops.entries().at(-1)!.entry;
    expect(last).toMatchObject({ kind: "amend", params: { name: null } });
    // The name is free again.
    rectOnXY(ops, [100, 0], [110, 10]);
    expect(must(ops.solid.extrude({ distance: 5, name: "Body1" }, meta(ops, "Body1 again")))).toMatchObject({ created_bodies: ["Body1"] });
    expect(refused(ops.amend(cut.feature, { name: "C" }, meta(ops, "name a cut")), "BadParams").context["pointer"]).toBe("/name");
  });

  // Value: protects=a name on an extrude that makes no body is refused, as the Extrude window offers none there;
  // fails_when=the name lands and is held (a later body cannot take it) though no body has it; why_new=/code-review
  // finding; seam=paramsError, the extrude method; no_claim=hostile values (hostile-params.test.ts).
  it("refuses a name on a cut, an intersect, or a join that makes no body", () => {
    const { ops } = twoBodies();
    rectOnXY(ops, [0, 0], [10, 10]);
    const changes: { operation: "cut" | "intersect" | "join"; targets?: string[] }[] = [{ operation: "cut" }, { operation: "intersect" }, { operation: "join", targets: ["A"] }, { operation: "join" }];
    for (const p of changes) {
      expect(refused(ops.solid.extrude({ distance: 5, name: "C", ...p }, meta(ops, "a named change")), "BadParams").context["pointer"]).toBe("/name");
    }
  });

  // Value: protects=renaming a body rebuilds nothing: a body step's memo is keyed by the makers of its bodies, so the
  // combine reuses its outcome under the new name; fails_when=the rename rebuilds every boolean on the body (memo keyed by
  // names); why_new=/code-review finding; seam=replay buildBodies memo, renamedOutcome; no_claim=the renamed extrude itself.
  it("reuses a combine's outcome when a body it took is renamed", () => {
    const { ops, a } = twoBodies();
    const c = must(ops.solid.combine({ target: "A", tools: ["B"] }, meta(ops, "join")));
    must(ops.amend(a.feature, { name: "Base" }, meta(ops, "rename")));
    const step = ops.getState().steps.find((s) => s.stepId === c.feature)!;
    expect(step).toMatchObject({ status: "ok", memoHit: true, bodyName: "Base" });
    expect(Object.keys(volumes(ops))).toEqual(["Base"]);
    close(volumes(ops)["Base"]!, JOIN);
  });

  // Value: protects=a log written by hand with short step ids names a boolean's faces as one with generated ids: a role a
  // boolean qualified is not qualified again; fails_when=the roles of a second boolean read `<maker>:<maker>:top` (a role
  // counted as qualified only when it starts with a 26-character id); why_new=/code-review finding; seam=replay qualified;
  // no_claim=none.
  it("qualifies a face once in a log with short step ids", () => {
    const { ops, a } = twoBodies();
    rectOnXY(ops, [0, 0], [10, 10]);
    const cut = must(ops.solid.extrude({ distance: 5, operation: "cut", targets: ["A"] }, meta(ops, "a corner")));
    must(ops.solid.combine({ target: "A", tools: ["B"] }, meta(ops, "join")));
    let text = JSON.stringify(ops.entries().map((e) => e.entry));
    const ids = [...new Set(ops.entries().map((e) => ("stepId" in e.entry ? e.entry.stepId : undefined)).filter((x): x is string => typeof x === "string"))];
    ids.forEach((id, i) => (text = text.split(id).join(`s${i + 1}`)));
    const fresh = PilotCadOps.fromEntries(kernel, solver, JSON.parse(text));
    const combine = fresh.getState().steps.find((s) => s.command === "solid.combine")!;
    expect(combine.status).toBe("ok");
    const roles = combine.topology!.faces.map((f) => f.role);
    const short = (id: string) => `s${ids.indexOf(id) + 1}`;
    expect(roles).toEqual(expect.arrayContaining([`${short(a.feature)}:top`, `${short(a.feature)}:${short(cut.feature)}:top`]));
    expect(roles.filter((r) => /^(s\d+):\1:/.test(r))).toEqual([]);
  });

  // Value: protects=a join with every body in scope that meets none joins into the body made first in the log, whatever
  // it is called now, and says so as upstream's note_join_apart; fails_when=the piece joins another body, or joins without
  // a word; why_new=/code-review finding (the scope followed the order of a map keyed by name, not the log);
  // seam=replay extrudeScope's order, applyTool; no_claim=bodies built out of log order (sessions), which this order covers
  // but this test does not build.
  it("joins a piece that meets nothing into the first body in the log, and says so", () => {
    const { ops, a } = twoBodies();
    must(ops.amend(a.feature, { name: "Zed" }, meta(ops, "rename A")));
    rectOnXY(ops, [200, 0], [210, 10]);
    const j = must(ops.solid.extrude({ distance: 5, operation: "join", all_bodies_touched: true }, meta(ops, "a piece apart")));
    expect(j).toMatchObject({ name: "Zed", changed_bodies: ["Zed"] });
    expect(j.warnings).toContain("the joined piece doesn't touch `Zed`, so `Zed` is now in 2 separate pieces (New Body makes it a body of its own)");
  });

  // Value: protects=amending a combine's tools or an extrude's targets after renaming another body it holds succeeds while
  // keeping the renamed body's maker, and still refuses naming the renamed target as its own tool; fails_when=combineBodiesError
  // re-validates the unchanged target by its stale pre-rename name or combineDecision drops decided.target;
  // why_new=pre-landing review; seam=cadops amendError, combineBodiesError, combineDecision, targetsDecision; no_claim=none.
  it("amends combine tools and extrude targets after a body rename, and refuses a renamed self-tool", () => {
    const latestOf = (o: PilotCadOps, step: string) => [...o.entries()].reverse().map((e) => e.entry).find((e) => (e.kind === "op" || e.kind === "amend") && e.stepId === step);
    const { ops, a, b } = twoBodies();
    const c = box(ops, { p0: [0, 30], p1: [20, 50], distance: 20, name: "C" }).extrude;
    const comb = must(ops.solid.combine({ target: "A", tools: ["B"] }, meta(ops, "join B")));
    must(ops.amend(a.feature, { name: "Base" }, meta(ops, "rename target")));
    expect(refused(ops.amend(comb.feature, { tools: ["Base"] }, meta(ops, "self via new name")), "BadParams").context["pointer"]).toBe("/tools");
    const added = must(ops.amend(comb.feature, { tools: ["B", "C"] }, meta(ops, "add C")));
    expect(added.evaluation.status).toBe("ok");
    expect(latestOf(ops, comb.feature)).toMatchObject({ decided: { target: a.feature, tools: [b.feature, c.feature] } });
    expect(Object.keys(volumes(ops))).toEqual(["Base"]);
    // Also for a targeted extrude when a kept target was renamed.
    const ops2 = twoBodies().ops;
    const a2 = ops2.getState().steps.find((s) => s.command === "solid.extrude" && s.bodyName === "A")!.stepId;
    const c2 = box(ops2, { p0: [0, 30], p1: [20, 50], distance: 20, name: "C" }).extrude;
    rectOnXY(ops2, [0, 0], [10, 45]);
    const cut = must(ops2.solid.extrude({ distance: 10, operation: "cut", targets: ["A"] }, meta(ops2, "cut A")));
    must(ops2.amend(a2, { name: "Base" }, meta(ops2, "rename A")));
    const cutBoth = must(ops2.amend(cut.feature, { targets: ["A", "C"] }, meta(ops2, "cut A and C")));
    expect(cutBoth.evaluation.status).toBe("ok");
    expect(latestOf(ops2, cut.feature)).toMatchObject({ decided: { targets: [a2, c2.feature] } });
  });

  // Value: protects=an amend cannot name a body a later step makes (replay reads each body at the step's place, where it
  // does not exist yet); fails_when=the amend lands and the step fails with a message that the body is not in the design;
  // why_new=/gstack-ship review (testing specialist); seam=cadops madeAfterError; no_claim=hand-written logs (replay's
  // namedBody still fails such a step).
  it("refuses an amend that names a body made after the step", () => {
    const { ops } = twoBodies();
    const comb = must(ops.solid.combine({ target: "A", tools: ["B"], keep_tools: true }, meta(ops, "join B")));
    box(ops, { p0: [0, 30], p1: [20, 50], distance: 20, name: "C" });
    expect(refused(ops.amend(comb.feature, { tools: ["C"] }, meta(ops, "a later body")), "BadParams").context["pointer"]).toBe("/tools/0");
    expect(refused(ops.amend(comb.feature, { target: "C", tools: ["B"] }, meta(ops, "a later target")), "BadParams").context["pointer"]).toBe("/target");
    // An extrude's targets, the same.
    rectOnXY(ops, [0, 0], [10, 45]);
    const cut = must(ops.solid.extrude({ distance: 10, operation: "cut", targets: ["A"] }, meta(ops, "cut A")));
    box(ops, { p0: [0, 60], p1: [20, 80], distance: 20, name: "D" });
    expect(refused(ops.amend(cut.feature, { targets: ["A", "D"] }, meta(ops, "a later D")), "BadParams").context["pointer"]).toBe("/targets/1");
  });

  // Value: protects=an amend naming a body a step before it removed is refused as it is asked, not landed as a step that
  // fails on replay; fails_when=the amend lands and the combine fails with "body B is gone"; why_new=/gstack-ship review
  // (adversarial); seam=cadops madeAfterError, ReplayState.consumedBy; no_claim=bodies an extrude join removes.
  it("refuses an amend that names a body a step before it removed", () => {
    const { ops } = twoBodies();
    const cut = must(ops.solid.combine({ target: "A", tools: ["B"], operation: "cut" }, meta(ops, "cut B away")));
    box(ops, { p0: [0, 60], p1: [20, 80], distance: 20, name: "C" });
    const join = must(ops.solid.combine({ target: "A", tools: ["C"] }, meta(ops, "join C")));
    const e = refused(ops.amend(join.feature, { tools: ["B"] }, meta(ops, "B instead")), "BadParams");
    expect(e.context["pointer"]).toBe("/tools/0");
    expect(e.what).toContain(`step ${cut.feature} removed B before it`);
    // The step that removed it may still be amended to name it.
    must(ops.amend(cut.feature, { tools: ["B"], operation: "join" }, meta(ops, "join B instead")));
  });

  // Value: protects=a sketch on a face, or a projection, of a body a boolean consumed before it is a conflict naming the
  // step that removed the body, as a fillet of it fails, instead of geometry read from the shape it had; fails_when=the
  // sketch builds on the consumed body's old face or the projection adds its outline; why_new=/gstack-ship review (red
  // team); seam=replay removedBefore, links producer; no_claim=the rebind that answers it, and the refusal's wording.
  it("conflicts on a face of a body a combine consumed", () => {
    const { ops, b } = twoBodies();
    must(ops.solid.combine({ target: "A", tools: ["B"], operation: "cut" }, meta(ops, "cut B away")));
    // Called after the combine: B's step exposes no faces to a new sketch, and a projection names the step that removed B.
    refused(ops.sketch.create({ plane: { face: { step: b.feature, role: "top" } } }, meta(ops, "on B's old top")), "UnresolvedReference");
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    const p = refused(ops.sketch.project({ refs: [{ face: { step: b.feature, role: "top" } }] }, meta(ops, "B's old top")), "BadParams");
    expect(p.what).toContain(`is on B, which step`);
    // A combine before the sketch that kept B, amended to consume it: the sketch on B's face becomes the conflict.
    const early = twoBodies();
    const c = must(early.ops.solid.combine({ target: "A", tools: ["B"], operation: "cut", keep_tools: true }, meta(early.ops, "cut, keeping B")));
    const s = must(early.ops.sketch.create({ plane: { face: { step: early.b.feature, role: "top" } } }, meta(early.ops, "on B's top")));
    must(early.ops.sketch.circleCenter({ center: [0, 0], radius: 2 }, meta(early.ops, "a pin")));
    must(early.ops.sketch.finish({}, meta(early.ops, "done")));
    must(early.ops.amend(c.feature, { keep_tools: false }, meta(early.ops, "B goes")));
    expect(early.ops.getState().steps.find((x) => x.stepId === s.feature)).toMatchObject({ status: "conflict", error: expect.stringContaining(`is on B, which step ${c.feature} removed`) });
  });

  // Value: protects=a fillet keeps the roles of the faces it trims and names each round after the edge it replaced and a
  // corner patch after its corner (upstream F<feature>:blend(<edge>)), so a sketch on a filleted body's face stays on it
  // when the fillet is amended, and a boolean keeps those names; fails_when=the fillet numbers its faces by position again
  // (face:<k>), a sketch on it is refused or moves, or a combine renames a round; why_new=/gstack-ship review (red team:
  // a filleted body had no stable face after a combine); seam=GeometryKernel.fillet names, replay's fillet; no_claim=the
  // faces of a round that OCCT splits.
  it("names a fillet's faces after what they came from, through an amend and a combine", () => {
    const { ops, a } = twoBodies();
    const corner = ["side:l1|side:l2", "side:l1|top", "side:l2|top"].map((role) => ({ step: a.feature, role }));
    const f = must(ops.solid.fillet({ edges: corner, radius: 3 }, meta(ops, "round a corner")));
    const roles = f.faces!.map((x) => x.role);
    expect(roles).toEqual(expect.arrayContaining(["top", "bottom", "side:l1", `${f.feature}:blend(side:l1|side:l2)`, `${f.feature}:blend(side:l1|top)`, `${f.feature}:blend(side:l1|side:l2|top)`]));
    expect(roles.filter((r) => /face:\d/.test(r))).toEqual([]);
    // A sketch on the fillet's top stays there when the fillet is amended.
    const s = must(ops.sketch.create({ plane: { face: { step: f.feature, role: "top" } } }, meta(ops, "on the rounded box's top")));
    must(ops.sketch.circleCenter({ center: [20, 20], radius: 2 }, meta(ops, "a pin")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.amend(f.feature, { radius: 5 }, meta(ops, "a larger round")));
    expect(ops.getState().steps.find((x) => x.stepId === s.feature)!.status).toBe("ok");
    // A boolean keeps a round's name as it is (qualified by the fillet's step) and qualifies the rest by the body's maker.
    const c = must(ops.solid.combine({ target: "A", tools: ["B"] }, meta(ops, "join")));
    const joined = c.faces!.map((x) => x.role);
    expect(joined).toEqual(expect.arrayContaining([`${f.feature}:blend(side:l1|side:l2)`, `${a.feature}:top`]));
    expect(joined.filter((r) => /face:\d/.test(r))).toEqual([]);
    must(ops.sketch.create({ plane: { face: { step: c.feature, role: `${a.feature}:top` } } }, meta(ops, "on the joined top")));
  });

  // Value: protects=an edge named by its position (`edge:<k>`: a cylinder's seam, one face on both sides) is refused to a
  // fillet, a projection and a resolve rebind, on an extrude and on a combine; fails_when=one of the three paths takes it
  // and the reference moves when an earlier step is amended; why_new=/gstack-ship review (adversarial, red team, testing);
  // seam=cadops numberedRole in edgeRefError, the projection's refs and rebindError; no_claim=a face:<k> fallback, which
  // no command makes now.
  it("refuses an edge numbered by position to a fillet, a projection and a rebind", () => {
    const { ops, b } = twoBodies();
    const seam = b.edges!.find((e) => /^edge:\d+$/.test(e.role))!;
    expect(seam).toBeDefined();
    expect(refused(ops.solid.fillet({ edges: [{ step: b.feature, role: seam.role }], radius: 1 }, meta(ops, "round the seam")), "BadParams").what).toContain("by position");
    const c = must(ops.solid.combine({ target: "A", tools: ["B"], keep_tools: true }, meta(ops, "join, keeping B")));
    const joinedSeam = c.edges!.find((e) => /(^|[:|(])edge:\d+/.test(e.role))!;
    expect(joinedSeam).toBeDefined();
    expect(refused(ops.solid.fillet({ edges: [{ step: c.feature, role: joinedSeam.role }], radius: 1 }, meta(ops, "round the seam")), "BadParams").what).toContain("by position");
    must(ops.sketch.create({ plane: { origin: [0, 0, 60], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "above")));
    expect(refused(ops.sketch.project({ refs: [{ edge: { step: b.feature, role: seam.role } }] }, meta(ops, "the seam")), "BadParams").context["pointer"]).toBe("/refs/0/edge");
    // A projection of B's top edge, orphaned when the combine consumes B, may not be rebound to the seam.
    const top = b.edges!.find((e) => e.role.startsWith("side:") && e.role.endsWith("|top"))!;
    must(ops.sketch.project({ refs: [{ edge: { step: b.feature, role: top.role } }] }, meta(ops, "B's top rim")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.amend(c.feature, { keep_tools: false }, meta(ops, "B goes")));
    const conflict = ops.getState().conflicts[0]!;
    expect(conflict).toBeDefined();
    expect(refused(ops.resolve(conflict.conflictKey, { rebind: { step: b.feature, role: seam.role } }, meta(ops, "onto the seam")), "BadParams").what).toContain("by position");
  });

  // Value: protects=a join that landed while the design had bodies, and makes one on replay once they are gone, takes a
  // name no later extrude on the path holds; fails_when=it mints Body<n> that a later extrude was given, and that extrude
  // fails; why_new=/gstack-ship review (red team); seam=replay freshName; no_claim=the minted name itself.
  it("names a body a join makes on replay without taking a later extrude's name", () => {
    const ops = new PilotCadOps(kernel, solver);
    const base = box(ops, { p1: [40, 40], distance: 20, name: "Box" }).extrude;
    rectOnXY(ops, [10, 10], [20, 20]);
    must(ops.solid.extrude({ distance: 30, operation: "join" }, meta(ops, "a boss on Box")));
    rectOnXY(ops, [100, 0], [110, 10]);
    const later = must(ops.solid.extrude({ distance: 5 }, meta(ops, "a body of its own")));
    expect(later).toMatchObject({ created_bodies: ["Body1"] });
    must(ops.retract(base.feature, meta(ops, "no Box")));
    expect(ops.getState().steps.find((x) => x.stepId === later.feature)!.status).toBe("ok");
    expect(Object.keys(volumes(ops))).toContain("Body1");
    expect(Object.keys(volumes(ops))).toHaveLength(2);
    // A cut that carries a name (a hand-written log: the call refuses one) holds none: the join takes Body2, not Body3.
    rectOnXY(ops, [100, 0], [105, 5]);
    const cut = must(ops.solid.extrude({ distance: 2, operation: "cut", targets: ["Body1"] }, meta(ops, "a notch")));
    const entries = ops.entries().map((e) => e.entry).map((e) => (e.kind === "op" && e.stepId === cut.feature ? { ...e, params: { ...e.params, name: "Body2" } } : e));
    expect(Object.keys(volumes(PilotCadOps.fromEntries(kernel, solver, entries))).sort()).toEqual(["Body1", "Body2"]);
  });

  // Value: protects=a role holding a position number with more than one #n after it, or inside a round's name, is refused
  // as one with a single #n is; fails_when=numberedRole's pattern takes one #n only and a sketch lands on `face:0#2#2`;
  // why_new=/gstack-ship review (adversarial: numberDuplicateRoles can append #n twice); seam=cadops POSITIONAL_ROLE;
  // no_claim=which faces a kernel leaves unexplained.
  it("refuses a face whose role holds a position number with several #n", () => {
    const unexplained: GeometryKernel = {
      ...kernelReads(kernel),
      extrude: (...a) => kernel.extrude(...a),
      // The fillet's top as a kernel that could not explain it, numbered twice over, would name it.
      fillet: (...a) => {
        const r = kernel.fillet(...a);
        return { ...r, topology: { ...r.topology, faces: r.topology.faces.map((f) => (f.role === "top" ? { ...f, role: `face:${f.index}#2#2` } : f)) } };
      },
      measure: (b) => kernel.measure(b),
      topology: (b) => kernel.topology(b),
      tessellate: (b, p, t) => kernel.tessellate(b, p, t),
    };
    const ops = new PilotCadOps(unexplained, solver);
    const a = box(ops, { p1: [40, 40], distance: 20, name: "A" }).extrude;
    const f = must(ops.solid.fillet({ edges: [{ step: a.feature, role: "side:l1|side:l2" }], radius: 3 }, meta(ops, "round a corner")));
    const numbered = f.faces!.find((x) => x.role.endsWith("#2#2"))!;
    expect(refused(ops.sketch.create({ plane: { face: { step: f.feature, role: numbered.role } } }, meta(ops, "on it")), "BadParams").what).toContain("by position");
  });
});
