// The joints between placed parts (docs/plans/2027-01-01-agent-command-interfaces.md): made on faces and edges that they
// follow, checked against where the parts stand, and what moves parts by them: joint.solve, occurrence.drag, kept poses.

import { describe, expect, it } from "vitest";
import { DesignOps } from "../src/ops/cadops.js";
import { expectClose, kernel, meta, must, refused, reopened, solver } from "./support.js";

const DEG = Math.PI / 180;
const run = (ops: DesignOps, command: string, params: Record<string, unknown>) => must(ops.execute(command, params, meta(ops, command))) as any;
const no = (ops: DesignOps, command: string, params: Record<string, unknown>, code = "BadParams") => refused(ops.execute(command, params, meta(ops, command)), code as never) as any;
const read = (ops: DesignOps, command: string, params: Record<string, unknown> = {}) => must(ops.read(command, params)) as any;
const asIs = (ops: DesignOps) => JSON.stringify([ops.entries(), ops.revision, ops.getState()]);
const list = (ops: DesignOps, params: Record<string, unknown> = {}) => read(ops, "joint.list", params);
const poses = (ops: DesignOps): Record<string, number[]> => Object.fromEntries((ops.getState() as any).occurrences.map((o: any) => [o.name, o.transform]));
const at = (ops: DesignOps, name: string) => { const m = poses(ops)[name]!; return [m[3]!, m[7]!, m[11]!]; };

/** A part with holes or pins of Ø6 at the places given, 5 mm high, standing at `place`. */
function part(ops: DesignOps, name: string, length: number, holes: readonly number[], place: readonly number[] = [0, 0, 0]): void {
  run(ops, "component.create", { name, parent: "root" });
  run(ops, "solid.box", { corner: [-5, -5, 0], length, width: 10, height: 5, name });
  for (const x of holes) run(ops, "solid.cylinder", { diameter: 6, height: 5, base: [x, 0, 0], operation: "cut", targets: [name] });
  if (place.some((v) => v !== 0)) run(ops, "occurrence.move", { occurrence: `${name}:1`, translate: place, move_grounded: true });
}
/** The upper rim of a part's hole. */
function rim(ops: DesignOps, body: string, x: number): { step: string; role: string; body: string } {
  const placed = at(ops, `${body}:1`), e = read(ops, "model.edges", { body }).edges.find((e: any) => e.curve === "circle" && Math.abs(e.mid[2] - placed[2]! - 5) < 1e-6 && Math.hypot(e.mid[0] - placed[0]! - x, e.mid[1] - placed[1]!) < 3.001);
  return { ...e.edge, body };
}
const turning = (ops: DesignOps, a: string, ax: number, b: string, bx: number, more: Record<string, unknown> = {}) => run(ops, "joint.create", { kind: "revolute", a: { on: rim(ops, a, ax) }, b: { on: rim(ops, b, bx) }, ...more });

/** A crank of 20 on a grounded frame, a rod of 50, and a block that slides along X: all stretched out. */
function crankDrive() {
  const ops = new DesignOps(kernel, solver);
  part(ops, "Frame", 100, [0]);
  part(ops, "Crank", 30, [0, 20]);
  part(ops, "Rod", 60, [0, 50], [20, 0, 0]);
  part(ops, "Block", 10, [0], [70, 0, 0]);
  const crank = turning(ops, "Frame", 0, "Crank", 0, { name: "Main" }).joint, pin = turning(ops, "Crank", 20, "Rod", 0).joint, wrist = turning(ops, "Rod", 50, "Block", 0).joint;
  const slide = run(ops, "joint.create", { kind: "slider", a: { occurrence: "Frame:1", frame: { origin: [70, 0, 0], z: [1, 0, 0] } }, b: { occurrence: "Block:1" }, name: "Rail" }).joint;
  return { ops, crank, pin, wrist, slide };
}

describe("joint.create", () => {
  it("joins two parts where they are, on the rims their holes have, and counts what is left free", () => {
    const { ops, crank } = crankDrive(), l = list(ops);
    expect(l.joints.map((j: any) => [j.name, j.kind, j.state, j.values.map((v: any) => v.value)])).toEqual([["Main", "revolute", "holds", [0]], ["Revolute 1", "revolute", "holds", [0]], ["Revolute 2", "revolute", "holds", [0]], ["Rail", "slider", "holds", [0]]]);
    expect(l.joints[0]).toMatchObject({ joint: crank, component: "root", a: { name: "Frame:1" }, b: { name: "Crank:1" } });
    expect(l.joints[0].a.on).toMatchObject({ step: expect.any(String), role: expect.any(String) });
    // Stretched out, its dead point, where the crank and the block can each start.
    expect(l.components).toMatchObject([{ component: "root", name: expect.any(String), floating: [] }]);
    expect(l.parts.find((p: any) => p.name === "Frame:1")).toMatchObject({ free: 0, held: "grounded" });
    expect(list(reopened(ops))).toEqual(l);
    must(ops.edit.undo(meta(ops, "one joint back")));
    expect(list(ops).total).toBe(3);
  });

  it("refuses two places that don't meet with how far they are apart, and brings one to the other when told to", () => {
    const ops = new DesignOps(kernel, solver);
    part(ops, "Frame", 60, [0]);
    part(ops, "Arm", 40, [0], [12, 30, 5]);
    const given = { kind: "revolute", a: { on: rim(ops, "Frame", 0) }, b: { on: rim(ops, "Arm", 0) } }, before = asIs(ops), e = no(ops, "joint.create", given);
    expect(e.what).toMatch(/32\.695565449 mm apart/);
    expect(e.context.gap).toEqual({ mm: expect.closeTo(Math.hypot(12, 30, 5), 6), deg: 0 });
    expect(asIs(ops)).toBe(before);
    expect(no(ops, "joint.create", { ...given, bring: "a" }, "Disabled").what).toMatch(/Frame:1 is grounded/);
    const r = run(ops, "joint.create", { ...given, bring: "b" });
    // An axis runs both ways: the arm keeps the side it has up. With `flip` it turns over.
    expect(r.moved).toMatchObject([{ name: "Arm:1", turned_deg: 0 }]);
    expectClose(at(ops, "Arm:1"), [0, 0, 0], 1e-9);
    expect(list(ops).joints[0]).toMatchObject({ state: "holds" });
    must(ops.edit.undo(meta(ops, "back")));
    expect(at(ops, "Arm:1")).toEqual([12, 30, 5]);
    run(ops, "joint.create", { ...given, bring: "b", flip: true });
    expect(poses(ops)["Arm:1"]![10]).toBeCloseTo(-1, 9);
    expect(list(ops).joints[0]).toMatchObject({ state: "holds" });
    must(ops.edit.undo(meta(ops, "back")));
    // Two faces that meet face each other.
    const top = (body: string) => ({ ...read(ops, "model.faces", { body }).faces.find((f: any) => f.plane_normal?.[2] === 1).face, body });
    run(ops, "joint.create", { kind: "planar", a: { on: top("Frame") }, b: { on: top("Arm") }, bring: "b" });
    expect(poses(ops)["Arm:1"]![10]).toBeCloseTo(-1, 9);
    expect(at(ops, "Arm:1")[2]).toBeCloseTo(10, 9);
    must(ops.edit.undo(meta(ops, "back")));
    expect(list(ops).total).toBe(0);
  });

  it("says what does not go: one part twice, no place, limits without the place now, a name that is taken", () => {
    const { ops, crank } = crankDrive();
    expect(no(ops, "joint.create", { kind: "ball", a: { occurrence: "Rod:1", frame: { z: [0, 0, 1] } }, b: { occurrence: "Rod:1" } }).what).toMatch(/another part than side a/);
    expect(no(ops, "joint.create", { kind: "ball", a: { occurrence: "Rod:1" }, b: { occurrence: "Crank:1" } }).what).toMatch(/place of the joint/);
    expect(no(ops, "joint.create", { kind: "ball", a: { occurrence: "Rod:9" }, b: { occurrence: "Crank:1" } }).context.candidates).toHaveLength(4);
    expect(no(ops, "joint.create", { joint: crank, limits: [[10, 90]] }).what).toMatch(/turn is 0°, past its limits 10 to 90/);
    expect(no(ops, "joint.create", { joint: crank, name: "Rail" }).what).toMatch(/no other joint has/);
    expect(no(ops, "joint.create", { kind: "revolute", a: { occurrence: "Rod:1" } }).what).toMatch(/given for a new joint/);
    expect(no(ops, "joint.create", { kind: "slider", a: { occurrence: "Rod:1", frame: { z: [0, 0, 1] } }, b: { occurrence: "Crank:1" }, limits: [null, null] }).what).toMatch(/one per value of a slider joint \(slide\)/);
    const r = run(ops, "joint.create", { joint: "Main", limits: [[-90, 90]], name: "Crank pin" });
    expect(r).toMatchObject({ joint: crank, name: "Crank pin", replaced: true });
    expect(list(ops).joints[0]).toMatchObject({ name: "Crank pin", values: [{ name: "turn", value: 0, unit: "deg", limits: [-90, 90], at_limit: null }] });
  });

  it("opens when an edit moves the hole it stands on, and joint.solve closes it", () => {
    const { ops } = crankDrive(), hole = (ops.getState() as any).steps.find((s: any) => s.command === "solid.cylinder" && JSON.stringify(s.params?.base) === "[50,0,0]");
    must(ops.amend(hole?.stepId ?? ops.entries().map((e: any) => e.entry).find((e: any) => e.command === "solid.cylinder" && e.params.base[0] === 50).stepId, { base: [45, 0, 0] }, meta(ops, "a shorter rod")));
    const open = list(ops, { state: "open" });
    expect(open.joints).toMatchObject([{ name: "Revolute 2", state: "open", why: expect.stringMatching(/5 mm apart/) }]);
    expect(open.joints[0].gap.mm).toBeCloseTo(5, 9);
    expect(no(ops, "occurrence.drag", { occurrence: "Block:1", translate: [-5, 0, 0] }, "Disabled").what).toMatch(/Revolute 2 is open/);
    const r = run(ops, "joint.solve", {});
    expect(r.joints.every((j: any) => j.state === "holds")).toBe(true);
    const [crank, block] = [list(ops).joints[0].values[0].value, at(ops, "Block:1")];
    // Somewhere on the way of the block that the shorter rod allows.
    expectClose(block[0]!, 20 * Math.cos(crank * DEG) + Math.sqrt(45 ** 2 - (20 * Math.sin(crank * DEG)) ** 2), 1e-6);
    expect(run(ops, "joint.solve", {}).revision).toBe(r.revision);
  });

  it("is broken, not silent, when its part or its face is gone, and can be cleared away", () => {
    const { ops, slide } = crankDrive();
    run(ops, "component.delete", { component: "Block" });
    const gone = list(ops, { state: "broken" }).joints;
    expect(gone.map((j: any) => j.name)).toEqual(["Revolute 2", "Rail"]);
    expect(gone[0].why).toMatch(/placement is gone/);
    const r = run(ops, "joint.delete", { broken: true });
    expect(r).toMatchObject({ left: 2, deleted: [{ name: "Revolute 2" }, { joint: slide }] });
    must(ops.edit.undo(meta(ops, "back")));
    must(ops.edit.undo(meta(ops, "the block again")));
    expect(list(ops).joints.every((j: any) => j.state === "holds")).toBe(true);
  });
});

describe("joint.solve", () => {
  it("drives a crank to an angle, and the rod and the block follow", () => {
    const { ops, crank } = crankDrive(), before = asIs(ops), values = (turn: number) => ({ values: [{ joint: crank, values: [turn] }] });
    const r = run(ops, "joint.solve", values(90));
    expectClose(at(ops, "Block:1"), [Math.sqrt(50 ** 2 - 20 ** 2), 0, 0], 1e-6);
    expectClose(at(ops, "Rod:1"), [0, 20, 0], 1e-6);
    expect(r.moved.map((m: any) => m.name)).toEqual(["Crank:1", "Rod:1", "Block:1"]);
    expect(list(ops).joints[0].values[0].value).toBeCloseTo(90, 6);
    expect(list(ops).components[0]).toMatchObject({ free: 1 });
    expect(at(reopened(ops), "Block:1")).toEqual(at(ops, "Block:1"));
    must(ops.edit.undo(meta(ops, "all of it back")));
    expect(JSON.parse(asIs(ops))[2].occurrences).toEqual(JSON.parse(before)[2].occurrences);
    expect(no(ops, "joint.solve", { values: [{ joint: crank, values: [1, 2] }] }).what).toMatch(/the 1 value of a revolute joint: turn \(degrees\)/);
    expect(no(ops, "joint.solve", { values: [{ joint: "Rail", values: [30] }] }, "Disabled").what).toMatch(/can't all hold with the values asked for/);
    expect(asIs(ops)).toContain("revision");
    expect(at(ops, "Block:1")).toEqual([70, 0, 0]);
  });

  it("turns an angle without limits the shorter way, past a half turn where that is it", () => {
    const ops = new DesignOps(kernel, solver);
    part(ops, "Frame", 40, [0]);
    part(ops, "Arm", 30, [0]);
    part(ops, "Flag", 30, [0, 20]);
    const turn = turning(ops, "Frame", 0, "Arm", 0).joint, to = (joint: string, v: number) => run(ops, "joint.solve", { values: [{ joint, values: [v] }] });
    to(turn, 170);
    // A second joint between the same two parts, which cannot pass 0: the long way round is closed.
    run(ops, "joint.create", { kind: "revolute", a: { on: rim(ops, "Frame", 0) }, b: { on: rim(ops, "Arm", 0) }, limits: [[-40, 40]], name: "Stop" });
    to(turn, -170);
    expect(list(ops).joints.find((j: any) => j.joint === turn).values[0].value).toBeCloseTo(-170, 6);
  });

  it("says no where solving one component alone would open a joint of another", () => {
    const ops = new DesignOps(kernel, solver);
    run(ops, "component.create", { name: "Hand", parent: "root" });
    const hand = (ops.getState() as any).activeComponent;
    for (const name of ["Palm", "Finger"]) { run(ops, "component.create", { name, parent: hand }); run(ops, "solid.box", { corner: [-5, -5, 0], length: 30, width: 10, height: 5, name }); }
    part(ops, "Base", 20, []);
    const ids = Object.fromEntries((ops.getState() as any).occurrences.map((o: any) => [o.name, o.id])), finger = [ids["Hand:1"], ids["Finger:1"]];
    run(ops, "occurrence.ground", { occurrence: "Palm:1", grounded: true });
    const bend = run(ops, "joint.create", { kind: "revolute", a: { occurrence: [ids["Hand:1"], ids["Palm:1"]], on: { axis: "Z" } }, b: { occurrence: finger }, name: "Bend" }).joint;
    run(ops, "joint.create", { kind: "rigid", a: { occurrence: "Base:1" }, b: { occurrence: finger }, name: "Held" });
    const before = asIs(ops), e = no(ops, "joint.solve", { component: hand, values: [{ joint: bend, values: [45] }] }, "Disabled");
    expect(e.what).toMatch(/would open Held/);
    expect(asIs(ops)).toBe(before);
  });

  it("counts a joint's limits by its kind also where the call does not say that", () => {
    const { ops } = crankDrive();
    expect(no(ops, "joint.create", { joint: "Main", limits: [[-90, 90], [0, 10]] }).context["pointer"]).toBe("/limits");
    expect(no(ops, "joint.create", { joint: "Main", kind: "rigid", limits: [[0, 1]] }).what).toMatch(/a rigid joint has no values/);
    run(ops, "joint.create", { joint: "Main", limits: [[-90, 90]] });
  });
});

describe("occurrence.drag", () => {
  it("pulls the block along its rail as far as the rod reaches, and says what held it", () => {
    const { ops, crank } = crankDrive();
    run(ops, "joint.solve", { values: [{ joint: crank, values: [90] }] });
    const r = run(ops, "occurrence.drag", { occurrence: "Block:1", translate: [10, 5, 0] });
    expect(r).toMatchObject({ reached: false, name: "Block:1", as_one: false, fixed: [{ name: "Frame:1", why: "grounded" }] });
    expectClose(at(ops, "Block:1"), [Math.sqrt(50 ** 2 - 20 ** 2) + 10, 0, 0], 1e-5);
    expect(r.left.mm).toBeCloseTo(5, 6);
    expect(r.held_by.map((j: any) => j.name)).toContain("Rail");
    expect(r.actual.moved_mm).toBeCloseTo(10, 5);
    // Further than the two are long.
    const far = run(ops, "occurrence.drag", { occurrence: "Block:1", translate: [100, 0, 0] });
    expectClose(at(ops, "Block:1"), [70, 0, 0], 1e-4);
    expect(far.reached).toBe(false);
    const before = asIs(ops), e = no(ops, "occurrence.drag", { occurrence: "Block:1", translate: [0, 5, 0], exact: true }, "Disabled");
    expect(e.what).toMatch(/Block:1 can't get there: 5 mm would be left, held by/);
    expect(e.context).toMatchObject({ reached: false, left: { mm: 5 } });
    expect(asIs(ops)).toBe(before);
  });

  it("takes a point to a point, turns past a half turn the way asked, and stops at a limit", () => {
    const { ops, crank } = crankDrive();
    const r = run(ops, "occurrence.drag", { occurrence: "Crank:1", at: [20, 0, 5], to: [0, 20, 5] });
    expect(r).toMatchObject({ reached: true, left: { mm: 0, deg: 0 }, held_by: [] });
    expectClose(r.actual.point, [0, 20, 5], 1e-5);
    must(ops.edit.undo(meta(ops, "back")));
    const turn = (angle: number) => run(ops, "occurrence.drag", { occurrence: "Crank:1", rotate: { origin: [0, 0, 0], axis: [0, 0, 1], angle } });
    expect(turn(270).reached).toBe(true);
    expectClose(at(ops, "Rod:1"), [0, -20, 0], 1e-5);
    must(ops.edit.undo(meta(ops, "back")));
    run(ops, "joint.create", { joint: crank, limits: [[-30, 60]] });
    const stopped = turn(300);
    expect(stopped.reached).toBe(false);
    expect(stopped.held_by[0]).toMatchObject({ name: "Main", limit: { value: "turn", at: 60, limits: [-30, 60] } });
    expect(list(ops).joints[0].values[0]).toMatchObject({ value: expect.closeTo(60, 5), at_limit: "to" });
  });

  it("goes on from where an earlier drag would leave the parts, along a way the point is led", () => {
    const { ops } = crankDrive(), before = asIs(ops), turn = (deg: number) => [20 * Math.cos(deg * DEG), 20 * Math.sin(deg * DEG), 5];
    let from: any[] = [], last: any;
    // Once around by way of the far dead point, and a quarter more: nothing of it is a change.
    for (let deg = 15; deg <= 450; deg += 15) {
      last = must(ops.tryDrag({ occurrence: "Crank:1", at: [20, 0, 5], to: turn(deg), from }));
      expect(last).toMatchObject({ reached: true });
      from = last.moved.map((m: any) => ({ occurrence: m.occurrence, transform: m.transform }));
    }
    expect(asIs(ops)).toBe(before);
    const r = run(ops, "occurrence.drag", { occurrence: "Crank:1", at: [20, 0, 5], to: turn(450), from });
    expect(r.moved.map((m: any) => m.name)).toEqual(last.moved.map((m: any) => m.name));
    expectClose(at(ops, "Rod:1"), [0, 20, 0], 1e-5);
    expectClose(at(ops, "Block:1"), [Math.sqrt(50 ** 2 - 20 ** 2), 0, 0], 1e-5);
    expect(list(ops).joints.every((j: any) => j.state === "holds")).toBe(true);
    must(ops.edit.undo(meta(ops, "one change")));
    expect(at(ops, "Rod:1")).toEqual([20, 0, 0]);
  });

  it("leads a point to a line, as what a view shows at one spot", () => {
    const { ops } = crankDrive(), to = [20 * Math.cos(60 * DEG), 20 * Math.sin(60 * DEG), 5], way = [1, 1, -1];
    // Somewhere else on the line: as a point of its own it would hold the crank back.
    const off = to.map((v, i) => v + 12 * way[i]!), plain = must(ops.tryDrag({ occurrence: "Crank:1", at: [20, 0, 5], to: off })) as any;
    expect(plain.reached).toBe(false);
    expect(Math.abs(plain.actual.turned_deg - 60)).toBeGreaterThan(1);
    const r = run(ops, "occurrence.drag", { occurrence: "Crank:1", at: [20, 0, 5], to: off, along: way });
    expect(r).toMatchObject({ reached: true, left: { mm: 0, deg: 0 }, held_by: [] });
    expect(r.actual.turned_deg).toBeCloseTo(60, 5);
    expect(no(ops, "occurrence.drag", { occurrence: "Crank:1", at: [20, 0, 5], to: off, along: [0, 0, 0] }).what).toMatch(/not zero/);
    expect(no(ops, "occurrence.drag", { occurrence: "Crank:1", translate: [1, 0, 0], along: way }).what).toMatch(/only a point/);
    // A part nothing holds goes square to the line alone.
    part(ops, "Loose", 10, [], [0, 90, 0]);
    run(ops, "occurrence.drag", { occurrence: "Loose:1", at: [0, 90, 0], to: [3, 90, 40], along: [0, 0, 1] });
    expectClose(at(ops, "Loose:1"), [3, 90, 0], 1e-9);
  });

  it("refuses to go on from places the parts can't have", () => {
    const { ops } = crankDrive(), here = poses(ops), drag = { occurrence: "Crank:1", at: [20, 0, 5], to: [0, 20, 5] }, by = (name: string, x: number) => ({ occurrence: name, transform: here[name]!.map((v, i) => (i === 3 ? v + x : v)) });
    const tries: [Record<string, unknown>, string, RegExp][] = [
      [{ ...drag, from: [by("Rod:1", 3)] }, "Disabled", /do not hold/],
      [{ ...drag, from: [by("Frame:1", 3)] }, "BadParams", /grounded/],
      [{ ...drag, from: [by("Rod:1", 0), by("Rod:1", 0)] }, "BadParams", /once/],
      [{ ...drag, from: [{ occurrence: "Rod:1", transform: [2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] }] }, "BadParams", /rigid placement/],
      [{ occurrence: "Crank:1", translate: [1, 0, 0], from: [] }, "BadParams", /only a drag of a point/],
    ];
    for (const [p, code, why] of tries) {
      const e = no(ops, "occurrence.drag", p, code);
      expect(e.what).toMatch(why);
      expect(refused(ops.tryDrag(p), code as never)).toEqual(e);
    }
  });

  it("leads a free chain on from where it was taken, as one", () => {
    const ops = new DesignOps(kernel, solver);
    part(ops, "Frame", 40, []);
    part(ops, "Crank", 30, [0, 20], [0, 50, 0]);
    part(ops, "Rod", 60, [0, 50], [20, 50, 0]);
    turning(ops, "Crank", 20, "Rod", 0);
    const first = must(ops.tryDrag({ occurrence: "Rod:1", at: [20, 50, 5], to: [30, 50, 5] })) as any;
    run(ops, "occurrence.drag", { occurrence: "Rod:1", at: [20, 50, 5], to: [30, 60, 5], from: first.moved.map((m: any) => ({ occurrence: m.occurrence, transform: m.transform })) });
    expectClose(at(ops, "Rod:1"), [30, 60, 0], 1e-9);
    expectClose(at(ops, "Crank:1"), [10, 60, 0], 1e-9);
  });

  it("stops at a limit beside the half turn, and does not come out at the other end", () => {
    const ops = new DesignOps(kernel, solver);
    part(ops, "Frame", 40, [0]);
    part(ops, "Arm", 30, [0]);
    const turn = turning(ops, "Frame", 0, "Arm", 0, { limits: [[-175, 175]] }).joint;
    run(ops, "joint.solve", { values: [{ joint: turn, values: [170] }] });
    const r = run(ops, "occurrence.drag", { occurrence: "Arm:1", rotate: { origin: [0, 0, 0], axis: [0, 0, 1], angle: 20 } });
    expect(r).toMatchObject({ reached: false, held_by: [{ joint: turn }] });
    expect(list(ops).joints[0].values[0].value).toBeCloseTo(175, 4);
  });

  it("keeps a grounded part, moves a free one all the way, and a free chain as one unless a part of it is held", () => {
    const ops = new DesignOps(kernel, solver);
    part(ops, "Frame", 40, []);
    part(ops, "Crank", 30, [0, 20], [0, 50, 0]);
    part(ops, "Rod", 60, [0, 50], [20, 50, 0]);
    expect(no(ops, "occurrence.drag", { occurrence: "Frame:1", translate: [1, 0, 0] }, "Disabled").what).toMatch(/grounded/);
    expect(run(ops, "occurrence.drag", { occurrence: "Rod:1", translate: [1, 2, 3] })).toMatchObject({ reached: true, as_one: false, held_by: [] });
    must(ops.edit.undo(meta(ops, "back")));
    turning(ops, "Crank", 20, "Rod", 0);
    const one = run(ops, "occurrence.drag", { occurrence: "Rod:1", rotate: { origin: [20, 50, 0], axis: [0, 0, 1], angle: 90 } });
    expect(one).toMatchObject({ reached: true, as_one: true });
    expectClose(at(ops, "Crank:1"), [20, 30, 0], 1e-9);
    must(ops.edit.undo(meta(ops, "back")));
    const alone = run(ops, "occurrence.drag", { occurrence: "Rod:1", rotate: { origin: [20, 50, 0], axis: [0, 0, 1], angle: 90 }, hold: ["Crank:1"] });
    expect(alone).toMatchObject({ reached: true, as_one: false, fixed: [{ name: "Crank:1", why: "held" }] });
    expect(at(ops, "Crank:1")).toEqual([0, 50, 0]);
    expect(alone.moved.map((m: any) => m.name)).toEqual(["Rod:1"]);
  });

  it("moves a part in every placement of the component it is in, and says so", () => {
    const ops = new DesignOps(kernel, solver);
    part(ops, "Frame", 40, [0]);
    run(ops, "component.create", { name: "Hinge", parent: "root" });
    const hinge = (ops.getState() as any).activeComponent;
    for (const name of ["Leaf", "Flap"]) { run(ops, "component.create", { name, parent: hinge }); run(ops, "solid.box", { corner: [-5, -5, 0], length: 30, width: 10, height: 5, name }); run(ops, "solid.cylinder", { diameter: 6, height: 5, base: [0, 0, 0], operation: "cut", targets: [name] }); }
    run(ops, "occurrence.ground", { occurrence: "Leaf:1", grounded: true });
    run(ops, "occurrence.copy", { occurrence: "Hinge:1", translate: [0, 100, 0] });
    const ids = Object.fromEntries((ops.getState() as any).occurrences.map((o: any) => [o.name, o.id]));
    run(ops, "joint.create", { kind: "revolute", a: { occurrence: [ids["Hinge:2"], ids["Leaf:1"]], on: { axis: "Z" } }, b: { occurrence: [ids["Hinge:2"], ids["Flap:1"]] } });
    expect(list(ops).joints[0]).toMatchObject({ component: hinge, state: "holds", a: { name: "Leaf:1" }, b: { name: "Flap:1" } });
    expect(no(ops, "occurrence.drag", { occurrence: "Flap:1", translate: [1, 0, 0] }).context.candidates).toEqual([[ids["Hinge:1"], ids["Flap:1"]], [ids["Hinge:2"], ids["Flap:1"]]]);
    const r = run(ops, "occurrence.drag", { occurrence: [ids["Hinge:2"], ids["Flap:1"]], rotate: { origin: [0, 100, 0], axis: [0, 0, 1], angle: 90 } });
    expect(r).toMatchObject({ reached: true, also_moves: [[ids["Hinge:1"], ids["Flap:1"]]] });
    expectClose(poses(ops)["Flap:1"]!, [0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0], 1e-7);
  });

  it("does on the design what a trial showed, and refuses an outdated one", () => {
    const { ops } = crankDrive(), params = { occurrence: "Crank:1", rotate: { origin: [0, 0, 0], axis: [0, 0, 1], angle: 30 } }, before = asIs(ops), old = meta(ops, "turn");
    const tried = read(ops, "edit.try", { id: "occurrence.drag", params });
    expect(asIs(ops)).toBe(before);
    expect(JSON.stringify(tried)).toContain("Rod");
    run(ops, "document.units", { units: "cm" });
    expect(refused(ops.execute("occurrence.drag", params, old), "Conflict")).toBeTruthy();
    expect(run(ops, "occurrence.drag", params).reached).toBe(true);
  });
});

describe("what would open a joint", () => {
  it("is refused by occurrence.move, .align and .reparent, or done when the call says so", () => {
    const { ops } = crankDrive(), before = asIs(ops);
    const e = no(ops, "occurrence.move", { occurrence: "Block:1", translate: [0, 0, 8] }, "Disabled");
    expect(e.what).toMatch(/would open Revolute 2 .*; Rail/);
    expect(no(ops, "occurrence.align", { occurrence: "Block:1", from: [70, 0, 0], to: [70, 0, 9] }, "Disabled").what).toMatch(/would open/);
    run(ops, "component.create", { name: "Box", parent: "root" });
    expect(no(ops, "occurrence.reparent", { occurrence: "Block:1", parent: "Box" }, "Disabled").what).toMatch(/would break Revolute 2; Rail/);
    must(ops.edit.undo(meta(ops, "back")));
    expect(JSON.parse(asIs(ops))[2].occurrences).toEqual(JSON.parse(before)[2].occurrences);
    // Along its rail the block goes nowhere alone either, as the rod holds it; the slider by itself would let it.
    run(ops, "occurrence.move", { occurrence: "Block:1", translate: [0, 0, 8], keep_joints: false });
    expect(list(ops, { state: "open" }).joints.map((j: any) => j.name)).toEqual(["Revolute 2", "Rail"]);
    run(ops, "joint.solve", { hold: ["Crank:1", "Rod:1"] });
    expectClose(at(ops, "Block:1"), [70, 0, 0], 1e-6);
  });
});

describe("rigid groups and component.unlock", () => {
  it("holds parts together and lets go of those named, in every placement, with the other joints kept", () => {
    const { ops, crank } = crankDrive();
    const r = run(ops, "joint.rigid_group", { occurrences: ["Crank:1", "Rod:1"] });
    expect(r.joints).toHaveLength(1);
    expect(r.freedom.every((f: any) => f.after === 0)).toBe(true);
    expect(run(ops, "joint.rigid_group", { occurrences: ["Crank:1", "Rod:1"] })).toMatchObject({ joints: [], already: [expect.any(String)] });
    expect(no(ops, "component.unlock", { component: "root", joints: [crank] }).what).toMatch(/Main is a revolute joint, which joint\.delete takes away/);
    expect(no(ops, "component.unlock", { component: "root", occurrences: ["Block:1"] }).what).toMatch(/none is on Block:1/);
    const u = run(ops, "component.unlock", { component: "root", occurrences: ["Rod:1"] });
    expect(u.released).toMatchObject([{ joint: r.joints[0].joint }]);
    expect(u.kept.map((j: any) => j.name)).toEqual(["Main", "Revolute 1", "Revolute 2", "Rail"]);
    expect(u.freedom.map((f: any) => f.name)).toEqual(expect.arrayContaining(["Crank:1", "Rod:1"]));
    expect(u.freedom.every((f: any) => f.before === 0 && f.after >= 1 && f.instances.length === 1)).toBe(true);
    expect(no(ops, "component.unlock", { component: "root" }, "Disabled").what).toMatch(/no rigid joint/);
    must(ops.edit.undo(meta(ops, "held again")));
    expect(list(ops).total).toBe(5);
  });
});

describe("component.capture_position", () => {
  it("keeps a pose worked out from a joint value, and puts the parts there later", () => {
    const { ops, crank } = crankDrive(), stretched = poses(ops);
    const r = run(ops, "component.capture_position", { name: "Up", values: [{ joint: crank, values: [90] }] });
    expect(r).toMatchObject({ position: "Up", applied: false, placements: 4, replaced: false });
    expect(r.values[0]).toMatchObject({ name: "Main", values: [expect.closeTo(90, 6)] });
    expect(poses(ops)).toEqual(stretched);
    expect(read(ops, "component.positions").positions).toMatchObject([{ name: "Up", status: "valid", stands: false, why: [], unknown: [] }]);
    const again = reopened(ops);
    run(again, "component.apply_position", { name: "Up" });
    expectClose(at(again, "Block:1"), [Math.sqrt(2100), 0, 0], 1e-6);
    const a = run(ops, "component.apply_position", { name: "Up" });
    expect(a.moved).toHaveLength(3);
    expect(poses(ops)).toEqual(poses(again));
    expect(list(ops).joints.every((j: any) => j.state === "holds")).toBe(true);
    expect(run(ops, "component.apply_position", { name: "Up" }).revision).toBe(a.revision);
    must(ops.edit.undo(meta(ops, "back")));
    expect(poses(ops)).toEqual(stretched);
  });

  it("takes transforms that agree with the joints, and keeps nothing of those that don't", () => {
    const { ops } = crankDrive(), c = Math.cos(30 * DEG), s = Math.sin(30 * DEG), turned = [c, -s, 0, 0, s, c, 0, 0, 0, 0, 1, 0], before = asIs(ops);
    const e = no(ops, "component.capture_position", { name: "Off", placements: [{ occurrence: "Crank:1", transform: [...turned.slice(0, 3), 4, ...turned.slice(4)] }] }, "Disabled");
    expect(e.what).toMatch(/can't all hold where what is given stays/);
    expect(e.context.open[0]).toMatchObject({ state: "open" });
    expect(no(ops, "component.capture_position", { name: "Off", placements: [{ occurrence: "Frame:1", transform: turned }] }).what).toMatch(/Frame:1 stands: it is grounded/);
    expect(no(ops, "component.capture_position", { name: "Off", placements: [{ occurrence: "Crank:1", transform: [2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] }] }).what).toMatch(/rigid placement/);
    expect(asIs(ops)).toBe(before);
    const r = run(ops, "component.capture_position", { name: "Thirty", placements: [{ occurrence: "Crank:1", transform: turned }], apply: true });
    expect(r).toMatchObject({ applied: true });
    expect(r.values[0].values[0]).toBeCloseTo(30, 8);
    expectClose(at(ops, "Block:1")[0]!, 20 * c + Math.sqrt(2500 - 400 * s * s), 1e-6);
    expect(read(ops, "component.positions").positions[0]).toMatchObject({ stands: true });
    expect(no(ops, "component.capture_position", { name: "Thirty" }).what).toMatch(/replace/);
    must(ops.edit.undo(meta(ops, "the pose and the move go together")));
    expect(asIs(ops)).not.toContain("Thirty:");
    expect(read(ops, "component.positions").positions).toEqual([]);
    expect(at(ops, "Block:1")).toEqual([70, 0, 0]);
  });

  it("goes stale when the parts no longer fit, and says why", () => {
    const { ops, crank } = crankDrive();
    run(ops, "component.capture_position", { name: "Up", values: [{ joint: crank, values: [90] }] });
    const hole = (ops.entries() as any[]).map((e) => e.entry).find((e) => e.command === "solid.cylinder" && e.params.base[0] === 50).stepId;
    must(ops.amend(hole, { base: [45, 0, 0] }, meta(ops, "a shorter rod")));
    expect(read(ops, "component.positions").positions[0]).toMatchObject({ status: "stale", why: [expect.stringMatching(/Revolute 2: its two frames are 5 mm apart/)] });
    expect(no(ops, "component.apply_position", { name: "Up" }, "Disabled").context.values[crank][0]).toBeCloseTo(90, 6);
    run(ops, "component.capture_position", { name: "Up", values: [{ joint: crank, values: [90] }], replace: true, apply: true });
    expectClose(at(ops, "Block:1")[0]!, Math.sqrt(45 ** 2 - 20 ** 2), 1e-6);
    expect(run(ops, "component.delete_position", { name: "Up" })).toMatchObject({ deleted: "Up", left: [] });
  });
});

describe("parts that a command would move without being asked", () => {
  /** A grounded frame, an arm 30 mm up, and its mirror image across YZ, which goes where the arm goes. */
  const mirrored = () => {
    const ops = new DesignOps(kernel, solver);
    part(ops, "Frame", 40, [0]);
    part(ops, "Arm", 10, [0], [20, 0, 30]);
    run(ops, "component.mirror", { components: ["Arm:1"], plane: "YZ" });
    return ops;
  };

  it("counts a mirror as moved with what it mirrors, and opens no joint by it", () => {
    const ops = mirrored(), lock = run(ops, "joint.create", { kind: "rigid", a: { occurrence: "Frame:1" }, b: { occurrence: "Arm:2" }, name: "Lock", z: [0, 0, 1] }).joint, before = asIs(ops);
    const e = no(ops, "occurrence.drag", { occurrence: "Arm:1", translate: [20, 0, 0], exact: true }, "Disabled");
    expect(e.what).toMatch(/would open Lock.*Arm:2 is a mirror and goes along/);
    expect(e.context.joints).toEqual([lock]);
    for (const [command, params] of [["occurrence.move", { occurrence: "Arm:1", translate: [20, 0, 0] }], ["component.capture_position", { name: "P", placements: [{ occurrence: "Arm:1", transform: [1, 0, 0, 40, 0, 1, 0, 0, 0, 0, 1, 30] }] }]] as const) expect(no(ops, command, params, "Disabled").what).toMatch(/Lock/);
    expect(asIs(ops)).toBe(before);
    run(ops, "joint.delete", { joints: ["Lock"] });
    expect(run(ops, "occurrence.drag", { occurrence: "Arm:1", translate: [20, 0, 0] }).moved.map((m: any) => m.name).sort()).toEqual(["Arm:1", "Arm:2"]);
  });

  it("keeps a pose with its mirrors in it, and goes back to it", () => {
    const ops = mirrored(), there = at(ops, "Arm:2");
    run(ops, "component.capture_position", { name: "Home" });
    run(ops, "component.capture_position", { name: "Out", placements: [{ occurrence: "Arm:1", transform: [1, 0, 0, 40, 0, 1, 0, 0, 0, 0, 1, 30] }], apply: true });
    const out = at(ops, "Arm:2");
    expect(out).not.toEqual(there);
    expect(read(ops, "component.positions").positions.map((x: any) => [x.name, x.status, x.stands])).toEqual([["Home", "valid", false], ["Out", "valid", true]]);
    run(ops, "component.apply_position", { name: "Home" });
    expectClose(at(ops, "Arm:2"), there, 1e-9);
  });

  it("refuses a joint value that a rigid joint beside it rules out", () => {
    const ops = new DesignOps(kernel, solver);
    part(ops, "Frame", 40, [0]);
    part(ops, "Arm", 30, [0]);
    turning(ops, "Frame", 0, "Arm", 0, { name: "Turn" });
    run(ops, "joint.create", { kind: "rigid", a: { occurrence: "Frame:1" }, b: { occurrence: "Arm:1" }, name: "Lock", z: [0, 0, 1] });
    const before = asIs(ops), ask = (to: number) => ({ values: [{ joint: "Turn", values: [to] }] });
    for (const [command, params] of [["component.capture_position", { name: "P", ...ask(45) }], ["joint.solve", ask(45)]] as const) expect(no(ops, command, params, "Disabled").what).toMatch(/Turn can't have the .* asked for: it stays at 0, as rigid joints/);
    expect(asIs(ops)).toBe(before);
    expect(run(ops, "joint.solve", ask(0)).moved).toEqual([]);
    run(ops, "joint.delete", { joints: ["Lock"] });
    expect(run(ops, "joint.solve", ask(45)).moved).toHaveLength(1);
  });

  it("goes the longer way round where the shorter is barred", () => {
    const ops = new DesignOps(kernel, solver);
    part(ops, "Frame", 40, [0]);
    part(ops, "Arm", 30, [0]);
    turning(ops, "Frame", 0, "Arm", 0, { name: "Free" });
    turning(ops, "Frame", 0, "Arm", 0, { name: "Stop", limits: [[-175, 175]] });
    for (const to of [170, -170]) {
      run(ops, "joint.solve", { values: [{ joint: "Free", values: [to] }] });
      for (const j of list(ops).joints) expect(j.values[0].value).toBeCloseTo(to, 6);
    }
  });

  it("finds for each of several angles the way that is free", () => {
    const ops = new DesignOps(kernel, solver);
    part(ops, "Frame", 140, [0, 100]);
    for (const [name, x, end] of [["One", 0, 175], ["Two", 100, 45]] as const) {
      part(ops, name, 30, [0], [x, 0, 0]);
      turning(ops, "Frame", x, name, 0, { name: `Free ${name}` });
      turning(ops, "Frame", x, name, 0, { name: `Stop ${name}`, limits: [[-end, end]] });
    }
    const to = (one: number, two: number) => run(ops, "joint.solve", { values: [{ joint: "Free One", values: [one] }, { joint: "Free Two", values: [two] }] });
    to(170, 0), to(-170, 10);
    expect(list(ops).joints.map((j: any) => Math.round(j.values[0].value))).toEqual([-170, -170, 10, 10]);
  });

  it("turns five angles at once the longer way", () => {
    const ops = new DesignOps(kernel, solver), at = [0, 40, 80, 120, 160];
    part(ops, "Frame", 200, at);
    for (const x of at) {
      part(ops, `Arm${x}`, 30, [0], [x, 0, 0]);
      turning(ops, "Frame", x, `Arm${x}`, 0, { name: `Free${x}` });
      turning(ops, "Frame", x, `Arm${x}`, 0, { name: `Stop${x}`, limits: [[-175, 175]] });
    }
    for (const to of [170, -170]) run(ops, "joint.solve", { values: at.map((x) => ({ joint: `Free${x}`, values: [to] })) });
    expect(list(ops).joints.map((j: any) => Math.round(j.values[0].value))).toEqual(Array(10).fill(-170));
    // And the last of several alone.
    run(ops, "joint.solve", { values: at.map((x) => ({ joint: `Free${x}`, values: [x === 160 ? 170 : 0] })) });
    run(ops, "joint.solve", { values: at.map((x) => ({ joint: `Free${x}`, values: [x === 160 ? -170 : 10] })) });
    expect(list(ops).joints.map((j: any) => Math.round(j.values[0].value))).toEqual([...Array(8).fill(10), -170, -170]);
  });

  it("solves parts that nothing connects each by its own steps", () => {
    const ops = new DesignOps(kernel, solver), at = { One: 0, Two: 100 };
    part(ops, "Frame", 140, [0, 100]);
    for (const [name, x] of Object.entries(at)) {
      part(ops, name, 30, [0], [x, 0, 0]);
      turning(ops, "Frame", x, name, 0, { name: `Free${name}` });
      turning(ops, "Frame", x, name, 0, { name: `Stop${name}`, limits: name === "One" ? [[-175, 175]] : [[-179, 179]] });
    }
    for (const to of [170, -170]) run(ops, "joint.solve", { values: Object.keys(at).map((n) => ({ joint: `Free${n}`, values: [to] })) });
    expect(list(ops).joints.every((j: any) => j.state === "holds" && Math.round(j.values[0].value) === -170)).toBe(true);
  });

  it("stops at limits that leave out next to nothing of a turn", () => {
    const ops = new DesignOps(kernel, solver), end = 179.9999985;
    part(ops, "Frame", 40, [0]);
    part(ops, "Arm", 30, [0]);
    const turn = turning(ops, "Frame", 0, "Arm", 0, { limits: [[-end, end]] }).joint;
    run(ops, "joint.solve", { values: [{ joint: turn, values: [170] }] });
    expect(run(ops, "occurrence.drag", { occurrence: "Arm:1", rotate: { origin: [0, 0, 0], axis: [0, 0, 1], angle: 20 } })).toMatchObject({ reached: false });
    expect(list(ops).joints[0].values[0].value).toBeCloseTo(180, 4);
  });

  it("steps over no angle that a limit leaves out", () => {
    const ops = new DesignOps(kernel, solver);
    part(ops, "Frame", 40, [0]);
    part(ops, "Arm", 30, [0]);
    turning(ops, "Frame", 0, "Arm", 0, { name: "Free" });
    turning(ops, "Frame", 0, "Arm", 0, { name: "Stop", limits: [[-179, 179]] });
    const to = (v: number) => ({ values: [{ joint: "Free", values: [v] }] });
    run(ops, "joint.solve", to(170));
    // Both ways round are barred: by two degrees past the half turn, and by what the second stop leaves of the rest.
    turning(ops, "Frame", 0, "Arm", 0, { name: "Second", limits: [[-10, 30]] });
    const before = asIs(ops);
    no(ops, "joint.solve", to(-170), "Disabled");
    expect(asIs(ops)).toBe(before);
    run(ops, "joint.delete", { joints: ["Second"] });
    run(ops, "joint.solve", to(-170));
    expect(list(ops).joints.every((j: any) => Math.round(j.values[0].value) === -170)).toBe(true);
  });

  it("applies a small turn given together with what it takes along", () => {
    const ops = new DesignOps(kernel, solver), s = 8e-8, c = Math.sqrt(1 - s * s);
    part(ops, "Arm", 30, [0]);
    part(ops, "Pin", 10, [0], [1000, 0, 0]);
    run(ops, "occurrence.ground", { occurrence: "Arm:1", grounded: false });
    run(ops, "joint.create", { kind: "revolute", a: { occurrence: "Arm:1", frame: { origin: [1000, 0, 0], z: [0, 0, 1] } }, b: { occurrence: "Pin:1" }, name: "Hinge" });
    run(ops, "component.capture_position", { name: "Turned", apply: true, placements: [{ occurrence: "Arm:1", transform: [c, -s, 0, 0, s, c, 0, 0, 0, 0, 1, 0] }, { occurrence: "Pin:1", transform: [1, 0, 0, 1000 * c, 0, 1, 0, 1000 * s, 0, 0, 1, 0] }] });
    expectClose(at(ops, "Pin:1"), [1000 * c, 1000 * s, 0], 1e-9);
    // Kept and not applied, it can be applied later.
    must(ops.edit.undo(meta(ops, "back")));
    run(ops, "component.capture_position", { name: "Turned", placements: [{ occurrence: "Arm:1", transform: [c, -s, 0, 0, s, c, 0, 0, 0, 0, 1, 0] }, { occurrence: "Pin:1", transform: [1, 0, 0, 1000 * c, 0, 1, 0, 1000 * s, 0, 0, 1, 0] }] });
    run(ops, "component.apply_position", { name: "Turned" });
    expectClose(at(ops, "Pin:1"), [1000 * c, 1000 * s, 0], 1e-9);
  });

  it("leaves a grounded part where it is to the last digit, and turns freely within a full turn of limits", () => {
    const ops = new DesignOps(kernel, solver);
    part(ops, "Frame", 40, [0]);
    part(ops, "Arm", 30, [0]);
    const was = poses(ops)["Frame:1"];
    run(ops, "component.capture_position", { name: "P", apply: true, placements: [{ occurrence: "Frame:1", transform: [1, 0, 0, 5e-6, 0, 1, 0, 0, 0, 0, 1, 0] }] });
    expect(poses(ops)["Frame:1"]).toEqual(was);
    turning(ops, "Frame", 0, "Arm", 0, { name: "Near", limits: [[-10, 10]] });
    turning(ops, "Frame", 0, "Arm", 0, { name: "Full", limits: [[-1.1, 358.9]] });
    run(ops, "joint.solve", { values: [{ joint: "Near", values: [-5] }] });
    expect(list(ops).joints[0].values[0].value).toBeCloseTo(-5, 6);
  });

  it("knows a half turn again from either side, and judges a mirror by where it comes to stand", () => {
    const ops = new DesignOps(kernel, solver);
    part(ops, "Frame", 40, [0]);
    part(ops, "Arm", 30, [0]);
    part(ops, "Block", 10, [], [0, 500, 0]);
    turning(ops, "Frame", 0, "Arm", 0, { name: "Turn" });
    const to = (v: number) => run(ops, "joint.solve", { values: [{ joint: "Turn", values: [v] }] });
    to(180);
    run(ops, "component.capture_position", { name: "Home" });
    to(30), to(180);
    run(ops, "occurrence.move", { occurrence: "Block:1", translate: [50, 0, 0] });
    run(ops, "component.apply_position", { name: "Home" });
    expect(at(ops, "Block:1")).toEqual([0, 500, 0]);

    const two = new DesignOps(kernel, solver);
    part(two, "Base", 10, []);
    part(two, "Long", 2010, [], [20, 0, 0]);
    run(two, "component.mirror", { components: ["Long:1"], plane: "YZ" });
    part(two, "Pin", 10, [], [980, 0, 0]);
    part(two, "Cube", 10, [], [0, 500, 0]);
    run(two, "component.capture_position", { name: "Home" });
    run(two, "occurrence.move", { occurrence: "Long:1", axis: [0, 0, 1], angle: 4e-6 });
    run(two, "occurrence.move", { occurrence: "Cube:1", translate: [50, 0, 0] });
    run(two, "component.apply_position", { name: "Home" });
    expect(at(two, "Cube:1")).toEqual([0, 500, 0]);
    expect(read(two, "component.positions").positions[0]).toMatchObject({ status: "valid", stands: true });
  });

  it("judges a mirror made after the pose was kept by where it would come to stand", () => {
    const ops = new DesignOps(kernel, solver);
    part(ops, "Frame", 40, []);
    part(ops, "Arm", 10, [], [20, 0, 0]);
    run(ops, "component.capture_position", { name: "Home" });
    run(ops, "occurrence.move", { occurrence: "Arm:1", translate: [0, 10, 0] });
    run(ops, "component.mirror", { components: ["Arm:1"], plane: "YZ" });
    run(ops, "joint.create", { kind: "slider", a: { occurrence: "Arm:1", on: { axis: "X" } }, b: { occurrence: "Arm:2" }, name: "Across" });
    expect(read(ops, "component.positions").positions[0]).toMatchObject({ status: "valid" });
    run(ops, "component.apply_position", { name: "Home" });
    expectClose(at(ops, "Arm:1"), [20, 0, 0], 1e-9);
    expect(list(ops).joints[0]).toMatchObject({ state: "holds" });
  });

  it("calls a pose stale that would take a mirror from its place, or whose joint is of another kind by now", () => {
    const ops = mirrored(), there = at(ops, "Arm:2"), box = (ops.entries() as any[]).map((e) => e.entry).filter((e) => e.command === "solid.box").at(-1).stepId;
    run(ops, "component.capture_position", { name: "Home" });
    must(ops.amend(box, { length: 30 }, meta(ops, "longer, so that its middle moves")));
    const off = at(ops, "Arm:2")[0]! - there[0]!;
    expect(Math.abs(off)).toBeGreaterThan(1);
    run(ops, "occurrence.move", { occurrence: "Arm:1", translate: [off, 0, 0] });
    expectClose(at(ops, "Arm:2"), there, 1e-9);
    // The mirror stands where it was kept; what it mirrors does not, and would take it along.
    expect(read(ops, "component.positions").positions[0]).toMatchObject({ status: "stale", why: [expect.stringContaining("is a mirror")] });
    expect(no(ops, "component.apply_position", { name: "Home" }, "Disabled").what).toMatch(/is a mirror/);

    const two = new DesignOps(kernel, solver);
    part(two, "Frame", 40, []);
    part(two, "Carriage", 30, []);
    const sides = (x: number) => ({ a: { occurrence: "Frame:1", frame: { origin: [x, 0, 0], z: [1, 0, 0] } }, b: { occurrence: "Carriage:1" } });
    const rail = run(two, "joint.create", { kind: "slider", ...sides(0) }).joint;
    run(two, "joint.solve", { values: [{ joint: rail, values: [360] }] });
    run(two, "component.capture_position", { name: "Extended" });
    run(two, "joint.create", { joint: rail, kind: "revolute", ...sides(360) });
    expect(read(two, "component.positions").positions[0]).toMatchObject({ status: "stale" });
  });

  it("calls a pose valid only where it can be applied", () => {
    const ops = new DesignOps(kernel, solver);
    for (const name of ["One", "Two"]) part(ops, name, 1010, []);
    part(ops, "Block", 10, [], [0, 500, 0]);
    run(ops, "occurrence.ground", { occurrence: "One:1", grounded: false });
    run(ops, "joint.create", { kind: "revolute", a: { occurrence: "One:1", frame: { origin: [1000, 0, 0], z: [0, 0, 1] } }, b: { occurrence: "Two:1" } });
    run(ops, "component.capture_position", { name: "Home" });
    run(ops, "occurrence.drag", { occurrence: "One:1", rotate: { origin: [0, 0, 0], axis: [0, 0, 1], angle: 4e-6 } });
    run(ops, "occurrence.ground", { occurrence: "One:1", grounded: true });
    run(ops, "occurrence.move", { occurrence: "Block:1", translate: [20, 0, 0] });
    const [home] = read(ops, "component.positions").positions, r = ops.execute("component.apply_position", { name: "Home" }, meta(ops, "home"));
    expect(r.ok).toBe(home.status === "valid");
  });

  it("moves no mirror that the call holds", () => {
    const ops = mirrored(), before = asIs(ops), placements = [{ occurrence: "Arm:1", transform: [1, 0, 0, 35, 0, 1, 0, 0, 0, 0, 1, 30] }];
    const said = [...placements, { occurrence: "Arm:2", transform: poses(ops)["Arm:2"] }];
    for (const [command, params] of [["component.capture_position", { name: "P", placements, apply: true }], ["component.capture_position", { name: "P", placements: said, apply: true }], ["occurrence.drag", { occurrence: "Arm:1", translate: [15, 0, 0] }]] as const) expect(no(ops, command, { ...params, hold: ["Arm:2"] }, "Disabled").what).toMatch(/Arm:2, which the call says stays, would go along as a mirror/);
    expect(no(ops, "component.capture_position", { name: "P", placements: said, apply: true }, "Disabled").what).toMatch(/Arm:2, which the call says stays/);
    // Not by a little either, which would add up.
    expect(no(ops, "occurrence.drag", { occurrence: "Arm:1", translate: [9e-6, 9e-6, 0], hold: ["Arm:2"], exact: true }, "Disabled").what).toMatch(/Arm:2/);
    expect(asIs(ops)).toBe(before);
    // Given but for rounding where it stands, a part moves by nothing, and no mirror with it.
    const was = poses(ops);
    for (let k = 1; k <= 3; k++) run(ops, "component.capture_position", { name: `P${k}`, hold: ["Arm:2"], placements: [{ occurrence: "Arm:1", transform: [1, 0, 0, 20 + k * 8e-8, 0, 1, 0, 0, 0, 0, 1, 30] }], apply: true });
    expect(poses(ops)).toEqual(was);
    run(ops, "occurrence.move", { occurrence: "Arm:1", axis: [0, 0, 1], angle: 33.3333 });
    const turned = poses(ops), rounded = (name: string) => ({ occurrence: name, transform: turned[name]!.map((v) => Number(v.toFixed(9))) });
    run(ops, "component.capture_position", { name: "Here", placements: [rounded("Arm:1"), rounded("Arm:2")], apply: true });
    expect(poses(ops)).toEqual(turned);
  });

  it("never moves a part that the call holds", () => {
    const ops = new DesignOps(kernel, solver);
    part(ops, "Frame", 40, []);
    part(ops, "Arm", 30, []);
    const to = [1, 0, 0, 10, 0, 1, 0, 0, 0, 0, 1, 0], placements = [{ occurrence: "Arm:1", transform: to }];
    expect(no(ops, "component.capture_position", { name: "P", hold: ["Arm:1"], placements, apply: true }).what).toMatch(/in `hold`/);
    expect(at(ops, "Arm:1")).toEqual([0, 0, 0]);
    run(ops, "component.capture_position", { name: "P", hold: ["Frame:1"], placements, apply: true });
    expect(at(ops, "Arm:1")).toEqual([10, 0, 0]);
  });
});

describe("what a change does to the joints", () => {
  it("is part of what a trial and a deletion say", () => {
    const { ops } = crankDrive(), hole = (ops.entries() as any[]).map((e) => e.entry).find((e) => e.command === "solid.cylinder" && e.params.base[0] === 50).stepId, before = asIs(ops);
    const r = read(ops, "edit.try", { amend: hole, params: { base: [45, 0, 0] } });
    expect(r.impact.joints).toEqual([{ joint: expect.any(String), name: "Revolute 2", before: "holds", after: "open", why: expect.stringMatching(/5 mm apart/) }]);
    expect(r.harm).toBe(true);
    expect(no(ops, "timeline.delete", { features: [hole], dependents: "refuse" }).what).toMatch(/joint Revolute 2 would be broken/);
    expect(asIs(ops)).toBe(before);
    expect(read(ops, "edit.try", { id: "occurrence.drag", params: { occurrence: "Crank:1", rotate: { origin: [0, 0, 0], axis: [0, 0, 1], angle: 10 } } }).impact.joints).toEqual([]);
    expect(read(ops, "browser.find", { kinds: ["joint"] }).found.map((m: any) => [m.what, m.name])).toEqual([["revolute", "Main"], ["revolute", "Revolute 1"], ["revolute", "Revolute 2"], ["slider", "Rail"]]);
  });
});
