// inspect.curvature_map, inspect.draft and inspect.accessibility (docs/plans/2027-01-01-agent-command-interfaces.md): how
// tightly faces bend, how they lean against a pull and what a straight tool gets to, on shapes whose answers are known by
// hand.

import { beforeAll, describe, expect, it } from "vitest";
import { DesignOps, type OpResult } from "../src/ops/cadops.js";
import { stlBinary } from "../src/ops/stl.js";
import { expectClose, kernel, meta, must, refused, reopened, solver } from "./support.js";

type Reply = OpResult & Record<string, any>;
const fresh = () => new DesignOps(kernel, solver);
const run = (ops: DesignOps, command: string, params: Record<string, unknown>) => must(ops.execute(command, params, meta(ops, command))) as Reply;
const read = (ops: DesignOps, command: string, params: Record<string, unknown> = {}) => must(ops.read(command, params)) as any;
const noRead = (ops: DesignOps, command: string, params: Record<string, unknown>, code = "BadParams") => refused(ops.read(command, params), code as never);
const asIs = (ops: DesignOps) => JSON.stringify([ops.entries(), ops.revision, ops.getState()]);
const facing = (ops: DesignOps, body: string, n: readonly number[]) => read(ops, "model.faces", { body }).faces.find((f: any) => f.plane_normal?.every((v: number, i: number) => Math.abs(v - n[i]!) < 1e-9));

/** A 40 × 30 × 20 block with a pocket of 20 × 14, 15 deep, its four upright corners rounded with 3 mm. */
function pocket() {
  const ops = fresh();
  run(ops, "solid.box", { corner: [0, 0, 0], length: 40, width: 30, height: 20, name: "Block" });
  run(ops, "solid.box", { corner: [10, 8, 5], length: 20, width: 14, height: 15, operation: "cut", targets: ["Block"] });
  const corners = read(ops, "model.edges", { body: "Block" }).edges.filter((e: any) => [10, 30].some((x) => Math.abs(e.mid[0] - x) < 1e-6) && [8, 22].some((y) => Math.abs(e.mid[1] - y) < 1e-6) && Math.abs(e.mid[2] - 12.5) < 1e-6);
  expect(corners).toHaveLength(4);
  const round = run(ops, "solid.fillet", { edges: corners.map((e: any) => e.edge), radius: 3 }).feature!;
  return { ops, round };
}
const cube = (size: number, at: readonly number[] = [0, 0, 0]) => {
  const p = [0, 1].flatMap((z) => [0, 1].flatMap((y) => [0, 1].flatMap((x) => [x * size + at[0]!, y * size + at[1]!, z * size + at[2]!])));
  return { positions: new Float32Array(p), indices: new Uint32Array([0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5]) };
};
function scan(ops: DesignOps, size: number, at: readonly number[]) {
  const path = must(ops.addAsset(stlBinary([cube(size, at)] as never, "Scan").bytes)).asset;
  return run(ops, "file.insert_mesh", { path, name: "Scan", units: "mm", gap: 0 });
}

describe("inspect.curvature_map", () => {
  let made: ReturnType<typeof pocket>;
  beforeAll(() => { made = pocket(); });

  it("tells the faces a cutter does not fit into, and that all others do", () => {
    const { ops, round } = made, before = asIs(ops);
    const all = read(ops, "inspect.curvature_map", { bodies: ["Block"], min_radius: 4 });
    expect(all).toMatchObject({ passes: false, total: { holds: 11, fails: 4, unproven: 0 }, left_out: [] });
    const bad = all.faces.filter((f: any) => f.verdict === "fails");
    for (const f of bad) {
      expect(f.face.step).toBe(round);
      expect(f).toMatchObject({ surface: "cylinder", method: "bounds", bulging: null });
      expectClose(f.hollow.radius_mm, 3, 1e-9);
      expectClose(f.hollow.no_less_than_mm, 3, 1e-9);
      expect(f.regions).toHaveLength(1);
      expectClose(f.regions[0].worst_radius_mm, 3, 1e-9);
      // The whole height of the corner.
      expect(f.regions[0].span.max[2] - f.regions[0].span.min[2]).toBeGreaterThan(13);
    }
    expectClose(all.tightest.hollow.radius_mm, 3, 1e-9);
    expect(all.tightest.bulging).toBeNull();
    // A 3 mm corner takes a cutter of 3 mm, and nothing bulges.
    expect(read(ops, "inspect.curvature_map", { min_radius: 3 })).toMatchObject({ passes: true, total: { holds: 15, fails: 0, unproven: 0 } });
    expect(read(ops, "inspect.curvature_map", { min_radius: 4, side: "bulging" }).passes).toBe(true);
    expect(read(ops, "inspect.curvature_map", { min_radius: 4, side: "hollow" }).total.fails).toBe(4);
    expect(asIs(ops)).toBe(before);
  });

  it("says holds of a free surface only with a bound over all of it, and stays unproven without", () => {
    const ops = fresh();
    run(ops, "solid.cylinder", { diameter: 20, height: 60, base: [0, 0, -30], name: "Tee" });
    run(ops, "solid.cylinder", { diameter: 12, height: 30, base: [0, 0, 0], axis: [1, 0, 0], operation: "join", targets: ["Tee"] });
    const where = read(ops, "model.edges", { body: "Tee" }).edges.filter((e: any) => Math.hypot(e.mid[0], e.mid[1]) < 10.001 && Math.abs(e.mid[2]) < 7 && e.mid[0] > 1);
    run(ops, "solid.fillet", { edges: where.map((e: any) => e.edge), radius: 1 });
    const r = read(ops, "inspect.curvature_map", { min_radius: 0.9, side: "hollow" });
    expect(r.passes).toBe(true);
    const round = r.faces.filter((f: any) => f.hollow && f.method === "bounds");
    expect(round.length).toBeGreaterThan(0);
    for (const f of round) expect(f.hollow.no_less_than_mm).toBeGreaterThanOrEqual(0.9 - 1e-6);
    // 1 mm is what was asked for, and OCCT builds it to some µm: that is no "holds" and no lie either.
    const near = read(ops, "inspect.curvature_map", { min_radius: 1, side: "hollow" });
    expect(near.passes).not.toBe(true);
    expect(read(ops, "inspect.curvature_map", { min_radius: 1.1, side: "hollow" })).toMatchObject({ passes: false });
  });

  it("takes faces by reference, and keeps to them through later features", () => {
    const { ops, round } = pocket(), ref = read(ops, "inspect.curvature_map", { min_radius: 4 }).faces.find((f: any) => f.verdict === "fails").face;
    run(ops, "solid.hole", { position: [5, 5, 20], direction: [0, 0, -1], diameter: 4 });
    const one = read(ops, "inspect.curvature_map", { faces: [ref], min_radius: 4 });
    expect(one.faces).toHaveLength(1);
    expect(one.faces[0]).toMatchObject({ face: { role: ref.role }, verdict: "fails" });
    expect(ref.step).toBe(round);
    const e = noRead(ops, "inspect.curvature_map", { faces: [{ step: round, role: "nothing" }] });
    expect(e.what).toContain("/faces/0");
  });

  it("leaves mesh bodies out and says so, and refuses what it can't look at", () => {
    const { ops } = pocket();
    scan(ops, 10, [100, 0, 0]);
    const r = read(ops, "inspect.curvature_map", { min_radius: 3 });
    expect(r.left_out).toMatchObject([{ body: "Scan", why: expect.stringContaining("mesh") }]);
    // Everything that was looked at holds, but not everything was.
    expect(r).toMatchObject({ passes: null, total: { fails: 0, unproven: 0 } });
    noRead(ops, "inspect.curvature_map", { bodies: ["Scan"] });
    noRead(ops, "inspect.curvature_map", { bodies: ["Nope"] }, "UnresolvedReference");
    for (const p of [{ min_radius: 0 }, { min_radius: -1 }, { samples: 1 }, { samples: 65 }, { side: "inside" }, { faces: [] }]) noRead(ops, "inspect.curvature_map", p);
    expect(read(fresh(), "inspect.curvature_map", { min_radius: 1 })).toMatchObject({ passes: null, faces: [] });
  });
});

describe("inspect.draft", () => {
  it("measures a taper, tells steep from undercut, and gives the pull its say", () => {
    const cup = (name: string, taper?: number) => {
      const ops = fresh();
      run(ops, "sketch.create", { plane: "XY", name });
      must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "the foot")));
      run(ops, "sketch.finish", {});
      run(ops, "solid.extrude", { distance: 20, name, ...(taper ? { taper } : {}) });
      return ops;
    };
    let ops = cup("Cup");
    // Straight sides have no draft, the top and the bottom all of it.
    const straight = read(ops, "inspect.draft", { pull: [0, 0, 1] });
    expect(straight).toMatchObject({ passes: false, total: { holds: 2, fails: 4, unproven: 0 }, min_draft_deg: 1 });
    expectClose(straight.pull, [0, 0, 1]);
    expect(straight.worst.deg).toBe(0);
    expect(straight.faces.filter((f: any) => f.verdict === "holds").map((f: any) => f.least.deg).sort()).toEqual([-90, 90]);
    ops = cup("Lean", 3);
    const leaned = read(ops, "inspect.draft", { pull: [0, 0, 1], min_draft: 2.9 }), walls = leaned.faces.filter((f: any) => Math.abs(Math.abs(f.least.deg) - 90) > 1);
    expect(leaned.passes).toBe(true);
    for (const f of walls) { expectClose(Math.abs(f.least.deg), 3, 1e-6); expect(f.verdict).toBe("holds"); }
    // Which way they lean decides with a mould that opens one way only.
    const way = Math.sign(walls[0].least.deg), along = read(ops, "inspect.draft", { pull: [0, 0, way], release: "along", faces: walls.map((f: any) => f.face) }), against = read(ops, "inspect.draft", { pull: [0, 0, -way], release: "along", faces: walls.map((f: any) => f.face) });
    expect(along).toMatchObject({ passes: true });
    expect(against).toMatchObject({ passes: false, total: { fails: 4 } });
    for (const f of against.faces) expect(f.regions.map((r: any) => r.why)).toEqual(["undercut"]);
    expect(read(ops, "inspect.draft", { pull: [0, 0, 1], min_draft: 3.1 }).total.fails).toBe(4);
  });

  it("splits a round face into the part that fails and the rest, and finds the parting", () => {
    const ops = fresh();
    run(ops, "solid.sphere", { diameter: 20, name: "Ball" });
    const r = read(ops, "inspect.draft", { pull: [0, 0, 1], min_draft: 10, samples: 40 }), [ball] = r.faces;
    expect(ball).toMatchObject({ leans: "mixed", verdict: "fails", crosses_parting: true });
    // Less than 10° of draft is a belt of 10 sin 10° to either side of the middle.
    const belt = ball.regions.filter((x: any) => x.why === "steep"), high = Math.max(...belt.map((x: any) => x.span.max[2])), low = Math.min(...belt.map((x: any) => x.span.min[2])), edge = 10 * Math.sin(Math.PI / 18);
    expect(high).toBeLessThanOrEqual(edge + 1e-6);
    expect(high).toBeGreaterThan(edge - 1);
    expectClose(low, -high, 0.6);
    expectClose(ball.most.bound_deg, 90, 1);
    // Laid down, a cylinder fails the same way.
    run(ops, "solid.cylinder", { diameter: 10, height: 30, base: [50, 0, 0], axis: [0, 1, 0], name: "Pin" });
    expect(read(ops, "inspect.draft", { pull: [0, 0, 1], bodies: ["Pin"] }).faces.find((f: any) => f.surface === "cylinder")).toMatchObject({ crosses_parting: true, verdict: "fails" });
  });

  it("takes a face or an axis for the pull, not what runs both ways", () => {
    const { ops } = pocket(), top = facing(ops, "Block", [0, 0, 1]).face, side = read(ops, "model.edges", { body: "Block" }).edges.find((e: any) => Math.abs(e.mid[2] - 10) < 1e-6).edge;
    expectClose(read(ops, "inspect.draft", { pull: top }).pull, [0, 0, 1]);
    const both = noRead(ops, "inspect.draft", { pull: side }).context["either"] as number[][];
    expect(both.map((v) => Math.abs(v[2]!))).toEqual([1, 1]);
    noRead(ops, "inspect.draft", { pull: [0, 0, 0] });
    expectClose(read(ops, "inspect.draft").pull, [0, 0, 1]);
    noRead(ops, "inspect.draft", { pull: [0, 0, 1], min_draft: 90 });
  });
});

describe("inspect.accessibility", () => {
  it("tells what a roof hides and names it", () => {
    const { ops } = pocket(), before = ops.revision;
    const open = read(ops, "inspect.accessibility", {});
    // From above: the top, and of the pocket its floor. Walls that run along the way are reached too; the outside below is not.
    const bottom = facing(ops, "Block", [0, 0, -1]).index, below = (r: any) => r.faces.find((f: any) => f.index === bottom);
    expect(below(open).status).toBe("unreachable");
    expect(below(open).regions[0].why).toBe("facing_away");
    expect(open.total.blocked).toBe(0);
    run(ops, "solid.box", { corner: [-5, 10, 30], length: 50, width: 10, height: 4, name: "Roof" });
    const shut = read(ops, "inspect.accessibility", { bodies: ["Block"] }), top = facing(ops, "Block", [0, 0, 1]).index, t = shut.faces.find((f: any) => f.index === top);
    expect(t.status).toBe("partly");
    expect(t.blocked).toBeGreaterThan(0);
    const gone = t.regions.filter((x: any) => x.why === "blocked");
    for (const g of gone) {
      expect(g.blockers.map((b: any) => b.body)).toEqual(["Roof"]);
      expect(g.span.min[1]).toBeGreaterThanOrEqual(10);
      expect(g.span.max[1]).toBeLessThanOrEqual(20);
    }
    // Only the body itself in the way, or from the side as well, and nothing of the roof counts.
    expect(read(ops, "inspect.accessibility", { bodies: ["Block"], obstacles: "own_body" }).total.blocked).toBe(0);
    expect(read(ops, "inspect.accessibility", { bodies: ["Block"], obstacles: ["Block"] }).total.blocked).toBe(0);
    const more = read(ops, "inspect.accessibility", { bodies: ["Block"], from: [[0, 0, 1], [0, 0, -1]] });
    expect(below(more).status).toBe("reachable");
    expect(more.from).toHaveLength(2);
    expect(ops.revision).toBe(before + 1);
  });

  it("sees a cover closer to the face than where its lines start", () => {
    for (const [z, thick] of [[10.0002, 0.0004], [10.0002, 5], [10.005, 1]] as const) {
      const ops = fresh(), low = Math.max(thick, 0.01);
      run(ops, "solid.box", { corner: [0, 0, 0], length: 10, width: 10, height: 10, name: "Block" });
      run(ops, "solid.box", { corner: [-1, -1, z], length: 12, width: 12, height: low, name: "Lid" });
      if (thick < low) run(ops, "solid.box", { corner: [-2, -2, z + thick], length: 14, width: 14, height: 1, operation: "cut", targets: ["Lid"] });
      const top = facing(ops, "Block", [0, 0, 1]).index, f = read(ops, "inspect.accessibility", { bodies: ["Block"] }).faces.find((x: any) => x.index === top);
      expect(f, `${z} ${thick}`).toMatchObject({ status: "unreachable", reachable: 0, regions: [{ why: "blocked", blockers: [{ body: "Lid" }] }] });
    }
  });

  it("names no cover for a place that only faces away", () => {
    const ops = fresh();
    run(ops, "solid.box", { corner: [0, 0, 0], length: 10, width: 10, height: 10, name: "Block" });
    run(ops, "solid.box", { corner: [-1, -1, -1.0002], length: 12, width: 12, height: 1, name: "Plate" });
    const below = facing(ops, "Block", [0, 0, -1]).index, of = (from: number[][]) => read(ops, "inspect.accessibility", { bodies: ["Block"], from }).faces.find((x: any) => x.index === below).regions;
    expect(of([[0, 0, 1]])).toMatchObject([{ why: "facing_away", blockers: [] }]);
    expect(of([[0, 0, -1]])).toMatchObject([{ why: "blocked", blockers: [{ body: "Plate" }] }]);
  });

  it("gives a tool its width: a ball does not get into the corners, a flat end leaves the floor's rim alone", () => {
    const { ops } = pocket(), floor = read(ops, "model.faces", { body: "Block" }).faces.find((f: any) => Math.abs(f.centroid[2] - 5) < 1e-6).index;
    const thin = read(ops, "inspect.accessibility", { tool: { diameter: 2 } }), wide = read(ops, "inspect.accessibility", { tool: { diameter: 8 } }), big = read(ops, "inspect.accessibility", { tool: { diameter: 15 } });
    const corners = (r: any) => r.faces.filter((f: any) => f.surface === "cylinder");
    // Corners of 3 mm take a ball of 1 mm radius, not one of 4.
    for (const f of corners(thin)) expect(f.reachable).toBeGreaterThan(0);
    for (const f of corners(wide)) expect(f.reachable).toBe(0);
    for (const f of corners(wide)) expect(f.regions.every((x: any) => x.why === "no_room" || x.why === "blocked")).toBe(true);
    // 15 mm does not fit between walls 14 apart at all.
    expect(big.faces.find((f: any) => f.index === floor)).toMatchObject({ reachable: 0, status: "unreachable" });
    expect(big.total.reachable).toBeLessThan(wide.total.reachable);
    expect(wide.total.reachable).toBeLessThan(thin.total.reachable);
    expect(wide.assumptions.join(" ")).toMatch(/holder|shank|straight/i);
  });

  it("sees mesh bodies in the way, and refuses what it can't use", () => {
    const { ops } = pocket();
    scan(ops, 20, [0, 0, 40]);
    const r = read(ops, "inspect.accessibility", { bodies: ["Block"] }), top = r.faces.find((f: any) => f.blocked > 0);
    expect(top.regions.find((x: any) => x.why === "blocked").blockers[0]).toMatchObject({ body: "Scan", face: null, index: null });
    noRead(ops, "inspect.accessibility", { obstacles: ["Nope"] }, "UnresolvedReference");
    for (const p of [{ from: [] }, { from: Array.from({ length: 17 }, () => [0, 0, 1]) }, { tool: { diameter: 0 } }, { tool: { diameter: 2, tip: "cone" } }, { samples: 1 }]) noRead(ops, "inspect.accessibility", p);
  });

  it("answers the same after the file is opened again", () => {
    const { ops } = pocket(), ask = { tool: { diameter: 6 } };
    expect(read(reopened(ops), "inspect.accessibility", ask)).toEqual(read(ops, "inspect.accessibility", ask));
  });
});
