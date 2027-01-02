// inspect.free_occurrences and inspect.sweep_clearance (docs/plans/2027-01-01-agent-cad-commands.md, "Geometry
// queries"), called as an agent calls them, with the scenes and values of upstream's tests
// (crates/engine/tests/unit/cmd/sweep_clearance_tests.rs and free_occurrences_tests.rs at ca999a7d371d).

import { describe, expect, it } from "vitest";
import { DesignOps, type OpResult } from "../src/ops/cadops.js";
import { REGISTRY } from "../src/ops/commands/index.js";
import { validate } from "../src/ops/schema.js";
import { expectClose, kernel, meta, must, refused, solver } from "./support.js";

type Reply = OpResult & Record<string, any>;
const run = (ops: DesignOps, command: string, params: Record<string, unknown>) => must(ops.execute(command, params, meta(ops, command))) as Reply;
const read = (ops: DesignOps, command: string, params: Record<string, unknown> = {}) => {
  const r = must(ops.read(command, params)) as any;
  expect(validate(command, REGISTRY.get(command)!.result!, r)).toBeNull();
  return r;
};
const no = (ops: DesignOps, command: string, params: Record<string, unknown>, code = "BadParams") => refused(ops.read(command, params), code as never).what;

/** A component with one 10 mm cube, its corner at `x`; answers the occurrence. */
function block(ops: DesignOps, component: string, body: string, x: number, grounded = false): string {
  run(ops, "component.activate", { component: "root" });
  const o = run(ops, "component.create", { name: component, grounded }).feature!;
  run(ops, "solid.box", { corner: [x, 0, 0], length: 10, width: 10, height: 10, name: body });
  run(ops, "component.activate", { component: "root" });
  return o;
}
/** Cubes BA (x 0 to 10) and BB (x 20 to 30), in components A and B. */
function blocks() {
  const ops = new DesignOps(kernel, solver), a = block(ops, "A", "BA", 0, true), b = block(ops, "B", "BB", 20);
  return { ops, a, b };
}
const sweep = (ops: DesignOps, params: Record<string, unknown>) => read(ops, "inspect.sweep_clearance", params);
const pair = (r: any, a: string, b: string) => r.pairs.find((p: any) => p.a === a && p.b === b);

describe("inspect.sweep_clearance", () => {
  it("slides a block into another: the least distance, the run of overlaps and the contact refined", () => {
    const { ops, b } = blocks(), before = JSON.stringify(read(ops, "component.list")), call = { occurrence: b, direction: [-1, 0, 0], from: 0, to: 30, step: 5 };
    const r = sweep(ops, { ...call, contact_tolerance: 0.25 });
    expect(r).toMatchObject({ steps: 7, pairs_tested: 1, pairs_culled: 0, sampling: expect.stringContaining("7 positions, at most 5 mm apart") });
    const p = pair(r, "BB", "BA");
    expect(p).toMatchObject({ min_clearance: 0, at: 10, overlap_intervals: [[15, 25]], unchecked_steps: 0 });
    expect(Math.abs(p.first_contact - 10)).toBeLessThanOrEqual(0.25);
    expect(sweep(ops, call).pairs[0].first_contact).toBe(15);
    expect(JSON.stringify(read(ops, "component.list"))).toBe(before);
    // Only touching is no contact, and back again is the same travel the other way.
    expect(pair(sweep(ops, { ...call, to: 10, contact_tolerance: 0.1 }), "BB", "BA")).toMatchObject({ min_clearance: 0, at: 10, overlap_intervals: [], first_contact: null });
    expect(pair(sweep(ops, { ...call, from: 30, to: 0 }), "BB", "BA")).toMatchObject({ at: 30, overlap_intervals: [[25, 15]], first_contact: 25 });
    // The last position is `to`, whatever the step.
    expect(sweep(ops, { ...call, to: 12 }).steps).toBe(4);
  });

  it("counts what is nearer than a clearance as contact, and says where a pair comes nearest", () => {
    const { ops, b } = blocks();
    expect(pair(sweep(ops, { occurrence: "B:1", direction: [0, 1, 0], from: 0, to: 20, step: 5, clearance: 12 }), "BB", "BA")).toMatchObject({ overlap_intervals: [[0, 15]], first_contact: 0 });
    const p = pair(sweep(ops, { occurrence: b, direction: [-1, 1, 0], from: 0, to: 15, step: 15 }), "BB", "BA"), along = 15 / Math.SQRT2;
    expect(p.at).toBe(15);
    expectClose(p.min_clearance, along - 10, 1e-6);
    expectClose(p.from[1], along, 1e-6);
    expectClose(p.to[1], 10, 1e-6);
    expectClose(p.from[0], p.to[0], 1e-6);
    expect(p.from[0]).toBeGreaterThan(20 - along - 1e-6);
    expect(p.from[0]).toBeLessThan(10 + 1e-6);
    expect(pair(sweep(ops, { occurrence: b, direction: [-1, 0, 0], from: 0, to: 30, step: 15 }), "BB", "BA")).not.toHaveProperty("from");
  });

  it("leaves out what lies far from the travel, and keeps to `against` and `bodies`", () => {
    const { ops, b } = blocks();
    block(ops, "F", "BF", 1000);
    expect(sweep(ops, { occurrence: b, direction: [-1, 0, 0], from: 0, to: 30, step: 10 })).toMatchObject({ pairs_tested: 1, pairs_culled: 1 });
    expect(pair(sweep(ops, { occurrence: b, direction: [1, 0, 0], from: 0, to: 980, step: 490 }), "BB", "BF").first_contact).toBe(980);
    block(ops, "C", "BC", -40);
    const far = { occurrence: b, direction: [-1, 0, 0], from: 0, to: 80, step: 10 };
    expect(sweep(ops, far).pairs_tested).toBe(2);
    expect(sweep(ops, { ...far, against: ["BC"] }).pairs.map((p: any) => p.b)).toEqual(["BC"]);
    expect(sweep(ops, { ...far, against: ["A:1"] }).pairs.map((p: any) => p.b)).toEqual(["BA"]);
    run(ops, "component.activate", { component: b });
    run(ops, "solid.box", { corner: [20, 20, 0], length: 10, width: 10, height: 10, name: "BX" });
    const near = { occurrence: b, direction: [-1, 0, 0], from: 0, to: 30, step: 5, clearance: 15, against: ["BA"] };
    expect(sweep(ops, near).pairs.map((p: any) => p.a).sort()).toEqual(["BB", "BX"]);
    expect(sweep(ops, { ...near, bodies: ["BB"] })).toMatchObject({ not_checked: ["BX"], pairs: [{ a: "BB" }] });
    for (const bodies of [["BA"], ["Nope"], []]) expect(ops.read("inspect.sweep_clearance", { ...near, bodies }).ok).toBe(false);
  });

  it("stops following a pair after its first contact where asked", () => {
    const { ops, b } = blocks(), call = { occurrence: b, direction: [-1, 0, 0], from: 0, to: 30, step: 5 };
    for (const ignore of [["BA"], ["BB"], [["BB", "BA"]], [["A:1", "B:1"]]]) expect(sweep(ops, { ...call, ignore_after_contact: ignore }).pairs[0], JSON.stringify(ignore)).toMatchObject({ overlap_intervals: [[15, 15]], first_contact: 15 });
    expect(sweep(ops, { ...call, ignore_after_contact: [["BB", "BB"]] }).pairs[0].overlap_intervals).toEqual([[15, 25]]);
  });

  it("moves every place of a part with its holder's turn, and a mirrored one the other way", () => {
    const { ops, b } = blocks();
    run(ops, "component.mirror", { components: [b], plane: { origin: [40, 0, 0], normal: [1, 0, 0] }, as: "instance" });
    // B (20 to 30) and its image (50 to 60) go toward each other: they meet after 10 mm each.
    const r = sweep(ops, { occurrence: b, direction: [1, 0, 0], from: 0, to: 12, step: 4, contact_tolerance: 0.01 }), p = r.pairs.find((x: any) => x.b !== "BA");
    expectClose(p.first_contact, 10, 0.01);
    expect(p.at).toBe(12);
  });

  it("leaves pairs saved as intended contacts alone", () => {
    const { ops, b } = blocks();
    run(ops, "assembly.intended_contact.add", { a: "BB", b: "BA", reason: "pressed in" });
    expect(sweep(ops, { occurrence: b, direction: [-1, 0, 0], from: 0, to: 30, step: 5 })).toMatchObject({ pairs: [], intended: [{ a: "BB", b: "BA", reason: "pressed in" }] });
  });

  it("refuses what it cannot sweep", () => {
    const { ops, b } = blocks(), ok = { occurrence: b, direction: [-1, 0, 0], from: 0, to: 30, step: 5 };
    for (const bad of [{ step: 0 }, { step: -5 }, { step: [5] }, { from: 1e30 }, { step: 0.001 }, { occurrence: "Nope" }, { occurrence: "root" }, { joint: "Rail" }, { direction: [0, 0, 0] }, { direction: "x" }, { clearance: -1 }, { clearance: 2e6 }, { contact_tolerance: 0 }, { ignore_after_contact: [1] }, { ignore_after_contact: [["BA", "BB", "BA"]] }]) expect(ops.read("inspect.sweep_clearance", { ...ok, ...bad }), JSON.stringify(bad)).toMatchObject({ ok: false, error: { code: "BadParams" } });
    for (const bad of [{ against: ["Nope"] }, { ignore_after_contact: ["Nope"] }]) no(ops, "inspect.sweep_clearance", { ...ok, ...bad }, "UnresolvedReference");
    expect(no(ops, "inspect.sweep_clearance", { ...ok, step: 0.001 })).toContain("1000");
  });
});

describe("inspect.free_occurrences", () => {
  it("lists what is not grounded, with the nearest other part", () => {
    const { ops, a, b } = blocks(), c = block(ops, "C", "BC", 30);
    expect(read(ops, "inspect.free_occurrences")).toEqual({
      occurrences: [
        { occurrence: b, name: "B:1", dof: 6, joints: [], nearest_neighbor: { occurrence: c, name: "C:1", body: "BC", distance_mm: 0, touching: true } },
        { occurrence: c, name: "C:1", dof: 6, joints: [], nearest_neighbor: { occurrence: b, name: "B:1", body: "BB", distance_mm: 0, touching: true } },
      ],
      driven: [],
      summary: { free: 2 },
      unchecked_count: 0,
    });
    run(ops, "occurrence.ground", { occurrence: c, grounded: true });
    expect(read(ops, "inspect.free_occurrences").occurrences.map((o: any) => o.occurrence)).toEqual([b]);
    expect(read(ops, "inspect.free_occurrences", { occurrences: [a] })).toMatchObject({ occurrences: [], summary: { free: 0 } });
    no(ops, "inspect.free_occurrences", { occurrences: ["Nope"] });
  });

  it("counts what joints hold, and leaves out a part they hold for good", () => {
    const { ops, a, b } = blocks(), c = block(ops, "C", "BC", 60);
    const hinge = (run(ops, "joint.create", { kind: "revolute", a: { occurrence: a, frame: { origin: [0, 0, 0], z: [0, 0, 1] } }, b: { occurrence: b } }) as any).joint;
    const list = () => read(ops, "inspect.free_occurrences").occurrences.map((o: any) => [o.occurrence, o.dof, o.joints]);
    expect(list()).toEqual([[b, 1, [hinge]], [c, 6, []]]);
    run(ops, "joint.rigid_group", { occurrences: [b, c] });
    expect(list().map((x: any) => x.slice(0, 2))).toEqual([[b, 1], [c, 1]]);
    run(ops, "joint.create", { joint: hinge, kind: "rigid" });
    expect(list()).toEqual([]);
  });

  it("names a body of the design itself, and nobody when it is alone", () => {
    const ops = new DesignOps(kernel, solver), b = block(ops, "B", "BB", 20);
    expect(read(ops, "inspect.free_occurrences").occurrences).toMatchObject([{ occurrence: b, nearest_neighbor: null }]);
    run(ops, "solid.box", { corner: [0, 0, 0], length: 10, width: 10, height: 10, name: "Base" });
    expect(read(ops, "inspect.free_occurrences").occurrences[0].nearest_neighbor).toMatchObject({ occurrence: null, name: "Base", distance_mm: 10, touching: false });
  });

  it("lists a mirrored placement apart, as what it follows is free or held", () => {
    const { ops, b } = blocks();
    run(ops, "component.mirror", { components: [b], plane: { origin: [40, 0, 0], normal: [1, 0, 0] }, as: "instance" });
    expect(read(ops, "inspect.free_occurrences")).toMatchObject({ occurrences: [{ occurrence: b }], driven: [{ follows: b, follows_name: "B:1", by: "mirror" }], summary: { free: 1 } });
    run(ops, "occurrence.ground", { occurrence: b, grounded: true });
    expect(read(ops, "inspect.free_occurrences")).toMatchObject({ occurrences: [], driven: [] });
  });
});
