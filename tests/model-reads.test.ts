// model.faces, .edges, .select, .threads, .body_features and .mesh (docs/plans/2027-01-01-agent-cad-commands.md, "Geometry
// queries"), called as an agent calls them. What upstream's tests in crates/engine/src/cmd/model_select_tests.rs and
// inspect_tests.rs at ca999a7d371d show, with the shapes' own numbers, and that each reference a listing gives is taken by
// the commands it is for.

import { describe, expect, it } from "vitest";
import { DesignOps, type OpResult } from "../src/ops/cadops.js";
import { REGISTRY } from "../src/ops/commands/index.js";
import { validate } from "../src/ops/schema.js";
import { expectClose, kernel, meta, must, refused, solver } from "./support.js";

type Reply = OpResult & Record<string, any>;
const fresh = () => new DesignOps(kernel, solver);
const run = (ops: DesignOps, command: string, params: Record<string, unknown>) => must(ops.execute(command, params, meta(ops, command))) as Reply;
const read = (ops: DesignOps, command: string, params: Record<string, unknown> = {}) => {
  const r = must(ops.read(command, params)) as any;
  expect(validate(command, REGISTRY.get(command)!.result!, r)).toBeNull();
  return r;
};
const no = (ops: DesignOps, command: string, params: Record<string, unknown>, code = "BadParams") => refused(ops.read(command, params), code as never).what;
const close = (v: readonly number[]) => v.map((x) => expect.closeTo(x, 6));

/** A 40 × 30 × 20 block with an 8 mm bore through (10, 15) and one upright edge rounded by 5. */
function part() {
  const ops = fresh();
  const block = run(ops, "solid.box", { corner: [0, 0, 0], length: 40, width: 30, height: 20, name: "Block" }).feature!;
  const bore = run(ops, "solid.cylinder", { diameter: 8, height: 20, base: [10, 15, 0], operation: "cut", targets: ["Block"] }).feature!;
  const edge = read(ops, "model.select", { kind: "edge", body: "Block", axis: [0, 0, 1], type: "line", length: { min: 19 } }).matches.find((m: any) => m.point[0] === 40 && m.point[1] === 30).ref;
  const round = run(ops, "solid.fillet", { edges: [edge], radius: 5 }).feature!;
  return { ops, block, bore, round };
}

describe("model.faces and model.edges", () => {
  it("list a body with the references commands take, exact sizes and what made each face", () => {
    const { ops, block, bore, round } = part();
    const { faces } = read(ops, "model.faces", { body: "Block" });
    expect(faces).toHaveLength(8);
    const wall = faces.find((f: any) => f.cylinder?.radius < 4.5), corner = faces.find((f: any) => f.cylinder?.radius > 4.5);
    expect(wall).toMatchObject({ surface_type: "cylinder", made_by: bore, plane_normal: null, area: expect.closeTo(160 * Math.PI, 6), cylinder: { radius: expect.closeTo(4, 9) } });
    expect(Math.hypot(wall.point[0] - 10, wall.point[1] - 15)).toBeCloseTo(4, 9);
    expect(corner).toMatchObject({ made_by: round, area: expect.closeTo(50 * Math.PI, 6) });
    const top = faces.find((f: any) => f.plane_normal?.[2] === 1);
    expect(top).toMatchObject({ made_by: block, area: expect.closeTo(1200 - 16 * Math.PI - 25 + (25 * Math.PI) / 4, 6) });
    // Every face has a name, and the name leads to it.
    for (const f of faces) expect(read(ops, "model.select", { kind: "face", adjacent_to: [f.face] }).matches.every((m: any) => m.index !== f.index)).toBe(true);
    const { edges } = read(ops, "model.edges", { body: "Block" });
    const rims = edges.filter((e: any) => e.curve === "circle" && e.start === null);
    expect(rims.map((e: any) => [e.length, e.circle.radius, e.edge !== null])).toEqual([0, 1].map(() => [expect.closeTo(8 * Math.PI, 9), expect.closeTo(4, 9), true]));
    // A rim's reference rounds it.
    run(ops, "solid.chamfer", { edges: [rims[0].edge], distance: 1 });
    expect(read(ops, "model.faces", { body: "Block" }).faces.filter((f: any) => f.surface_type === "cone")).toHaveLength(1);
  });

  it("give every edge that is left a name after rounds, each taken by a further one", () => {
    const { ops, round } = part();
    const edges = read(ops, "model.edges", { body: "Block" }).edges;
    const open = edges.filter((e: any) => e.edge === null && e.faces.length === 2);
    expect(open).toEqual([]);
    expect(edges.filter((e: any) => e.edge?.step === round).length).toBeGreaterThan(0);
    // Each alone, on a copy: a fillet of it builds.
    for (const e of edges.filter((x: any) => x.curve === "line" && x.faces.length === 2 && !x.edge.role.includes("blend"))) {
      const copy = part().ops;
      const before = copy.getState().bodies[0]!.measures.volume_mm3!;
      run(copy, "solid.chamfer", { edges: [read(copy, "model.edges", { body: "Block" }).edges[e.index].edge], distance: 0.5 });
      expect(copy.getState().bodies[0]!.measures.volume_mm3).toBeLessThan(before);
    }
  });

  it("read a body as it was right after a feature, under the names it had then", () => {
    const { ops, block, bore } = part();
    expect(read(ops, "model.faces", { body: "Block", at: block }).faces).toHaveLength(6);
    expect(read(ops, "model.edges", { body: "Block", at: block }).edges.map((e: any) => e.length).sort((a: number, b: number) => a - b)).toEqual([20, 20, 20, 20, 30, 30, 30, 30, 40, 40, 40, 40].map((x) => expect.closeTo(x, 9)));
    const after = read(ops, "model.faces", { body: "Block", at: bore });
    expect(after.faces).toHaveLength(7);
    expect(after.faces.every((f: any) => f.face !== null)).toBe(true);
    run(ops, "solid.move", { bodies: ["Block"], translate: [100, 0, 0] });
    // The move came later: the body is where it was.
    expect(Math.max(...read(ops, "model.edges", { body: "Block", at: bore }).edges.map((e: any) => e.mid[0]))).toBeCloseTo(40, 9);
    expect(Math.min(...read(ops, "model.edges", { body: "Block" }).edges.map((e: any) => e.mid[0]))).toBeCloseTo(100, 9);
    expect(no(ops, "model.faces", { body: "Block", at: "nothing" })).toContain("no feature nothing");
    expect(no(ops, "model.faces", { body: "Lid" }, "UnresolvedReference")).toContain("Lid");
  });

  it("read each place of a component's body where it stands, with the names of the body itself", () => {
    const ops = fresh();
    const c = run(ops, "component.create", { name: "Peg" }).feature!;
    run(ops, "component.activate", { component: c });
    run(ops, "solid.cylinder", { diameter: 10, height: 5, name: "Pin" });
    run(ops, "component.activate", { component: "root" });
    run(ops, "occurrence.copy", { occurrence: c, translate: [50, 0, 0] });
    const further = [...ops.getState().bodies].length === 1 ? "Pin (Peg:2)" : "";
    const here = read(ops, "model.faces", { body: "Pin" }).faces, there = read(ops, "model.faces", { body: further }).faces;
    expect(there.map((f: any) => f.face)).toEqual(here.map((f: any) => f.face));
    there.forEach((f: any, k: number) => expectClose(f.centroid, [here[k].centroid[0] + 50, here[k].centroid[1], here[k].centroid[2]], 1e-9));
    // Found in both places.
    expect(read(ops, "model.select", { kind: "face", type: "cylinder" }).matches.map((m: any) => m.body)).toEqual(["Pin", further]);
  });
});

describe("model.select", () => {
  it("finds by surface, direction, size, maker and neighbour", () => {
    const { ops, bore, round } = part();
    const find = (q: Record<string, unknown>) => read(ops, "model.select", { body: "Block", ...q }).matches;
    expect(find({ kind: "face", normal: [0, 0, 5] })).toHaveLength(1);
    expect(find({ kind: "face", type: "cylinder" })).toHaveLength(2);
    expect(find({ kind: "face", feature: bore }).map((m: any) => m.made_by[0].id)).toEqual([bore]);
    expect(find({ kind: "face", area: { min: 1000 } })).toHaveLength(2);
    const top = find({ kind: "face", normal: [0, 0, 1] })[0].ref, wall = find({ kind: "face", feature: bore })[0].ref;
    // The top and the bore share one rim.
    expect(find({ kind: "edge", adjacent_to: [top, wall] })).toMatchObject([{ type: "circle", point: close([0, 1, 2].map((k) => find({ kind: "edge", adjacent_to: [top, wall] })[0].point[k])), length: expect.closeTo(8 * Math.PI, 6), axis: [0, 0, expect.any(Number)] }]);
    expect(find({ kind: "edge", feature: round })).toHaveLength(4);
    expect(find({ kind: "edge", axis: [0, 0, -1], type: "line" })).toHaveLength(6);
    expect(find({ kind: "face", adjacent_to: [wall] }).map((m: any) => m.normal)).toEqual(expect.arrayContaining([[0, 0, 1], [0, 0, -1]]));
  });

  it("keeps what reaches furthest: a box's top, not its sides; a round side, not its ends", () => {
    const { ops } = part();
    const far = (q: Record<string, unknown>) => read(ops, "model.select", { body: "Block", ...q }).matches;
    expect(far({ kind: "face", furthest: [0, 0, 1] })).toMatchObject([{ normal: [0, 0, 1], reach: expect.closeTo(20, 9), reach_nearest: expect.closeTo(20, 9), reach_slack: 0 }]);
    // The top's edges, not the upright ones that end there: three sides, two cut short, the round and the bore's rim.
    expect(far({ kind: "edge", furthest: [0, 0, 1] })).toHaveLength(6);
    const ops2 = fresh();
    run(ops2, "solid.cylinder", { diameter: 10, height: 20, base: [3, 4, 0], name: "Pin" });
    const side = read(ops2, "model.select", { kind: "face", furthest: [1, 1, 0], mode: "one" }).matches[0];
    expect(side).toMatchObject({ type: "cylinder", reach: expect.closeTo(7 / Math.SQRT2 + 5, 9) });
    expect(read(ops2, "model.select", { kind: "edge", type: "circle", furthest: [1, 0, 0] }).matches[0].reach).toBeCloseTo(8, 9);
  });

  it("refuses what does not fit, and in mode one names the candidates", () => {
    const { ops } = part();
    expect(no(ops, "model.select", { kind: "edge", normal: [0, 0, 1] })).toContain("for edges give `axis`");
    expect(no(ops, "model.select", { kind: "face", length: { min: 1 } })).toContain("for faces give `area`");
    expect(no(ops, "model.select", { kind: "face", type: "line" })).toContain("a face is never that");
    expect(no(ops, "model.select", { kind: "face", area: { min: 5, max: 4 } })).toContain("`min` not above `max`");
    expect(no(ops, "model.select", { kind: "face", normal: [0, 0, 0] })).toContain("not zero");
    const many = no(ops, "model.select", { kind: "face", type: "cylinder", mode: "one" });
    expect(many).toContain("2 faces match");
    expect(many).toContain("made by");
    expect(no(ops, "model.select", { kind: "face", type: "sphere", mode: "one" })).toContain("no face of any exact body matches");
    run(ops, "solid.sphere", { diameter: 4, center: [100, 0, 0], name: "Ball" });
    expect(no(ops, "model.select", { kind: "face", furthest: [1, 0, 0] })).toContain("is a sphere: add `type`");
    expect(no(ops, "model.select", { kind: "face", adjacent_to: [{ step: "x", role: "y" }] })).toContain("no body has all of them");
  });
});

describe("model.threads, model.body_features and model.mesh", () => {
  it("lists the threads where they are", () => {
    const ops = fresh();
    run(ops, "solid.box", { length: 30, width: 30, height: 20, name: "Block" });
    const hole = run(ops, "solid.hole", { position: [10, 10, 20], direction: [0, 0, -1], thread: "M8" }).feature;
    expect(read(ops, "model.threads").threads).toMatchObject([{ feature: hole, body: "Block", designation: "M8", major_diameter: 8, internal: true, hand: "right", starts: 1, modeled: false, axis: [0, 0, -1] }]);
    run(ops, "timeline.suppress", { feature: hole });
    expect(read(ops, "model.threads").threads).toEqual([]);
  });

  it("tells which features made each body, through a combine and a split", () => {
    const ops = fresh();
    const a = run(ops, "solid.box", { length: 30, width: 10, height: 10, name: "A" }).feature!;
    const b = run(ops, "solid.box", { corner: [25, 0, 0], length: 30, width: 10, height: 10, name: "B" }).feature!;
    const hole = run(ops, "solid.hole", { position: [50, 5, 10], direction: [0, 0, -1], diameter: 4, targets: ["B"] }).feature!;
    const other = run(ops, "solid.box", { corner: [0, 100, 0], length: 5, width: 5, height: 5, name: "C" }).feature!;
    const join = run(ops, "solid.combine", { target: "A", tools: ["B"], operation: "join" }).feature!;
    const of = (body: string) => read(ops, "model.body_features", { body }).bodies[0].features.map((f: any) => f.id);
    expect(of("A")).toEqual([a, b, hole, join]);
    expect(of("C")).toEqual([other]);
    const split = run(ops, "solid.split_body", { body: "A", plane: { origin: [20, 0, 0], normal: [1, 0, 0] } }).feature!;
    const all = read(ops, "model.body_features").bodies;
    expect(all).toHaveLength(3);
    for (const x of all) if (x.body !== "C") expect(x.features.map((f: any) => f.id)).toEqual([a, b, hole, join, split]);
  });

  it("gives a body as triangles with shared corners", () => {
    const ops = fresh();
    run(ops, "solid.box", { length: 10, width: 20, height: 30, name: "Block" });
    const m = read(ops, "model.mesh", { body: "Block" });
    expect(m).toMatchObject({ tolerance: 0.05, closed: true });
    expect(m.vertices).toHaveLength(8);
    const vol = m.triangles.reduce((s: number, t: number[]) => {
      const [a, b, c] = t.map((k) => m.vertices[k]) as [number[], number[], number[]];
      return s + (a[0]! * (b[1]! * c[2]! - b[2]! * c[1]!) - a[1]! * (b[0]! * c[2]! - b[2]! * c[0]!) + a[2]! * (b[0]! * c[1]! - b[1]! * c[0]!)) / 6;
    }, 0);
    expect(vol).toBeCloseTo(6000, 6);
    expect(no(ops, "model.mesh", { body: "Block", tolerance: 0 })).toContain("above 0");
    run(ops, "solid.sphere", { diameter: 200, center: [200, 0, 0], name: "Ball" });
    expect(no(ops, "model.mesh", { body: "Ball", tolerance: 0.01 })).toContain("at most 8192 corners");
  });
});
