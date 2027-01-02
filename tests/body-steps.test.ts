import { beforeEach, describe, expect, it } from "vitest";
import { DesignOps, type OpResult } from "../src/ops/cadops.js";
import type { ErrorCode } from "../src/ops/errors.js";
import { expectClose, kernel, meta, must, refused, reopened, solver } from "./support.js";

// The commands that work finished bodies over (src/ops/bodySteps.ts): moved, replaced, deleted and split faces, scaled and
// repaired bodies, and boxes round them. Expected values are worked out by hand, or are those of upstream's own tests
// (crates/engine/src/cmd/face_tests.rs and features_more_tests.rs at ca999a7d371d).

let ops: DesignOps;
const run = (id: string, params: Record<string, unknown>): OpResult & { feature: string } => must(ops.execute(id, params, meta(ops, id))) as OpResult & { feature: string };
const no = (id: string, params: Record<string, unknown>, code: ErrorCode = "BadParams") => refused(ops.execute(id, params, meta(ops, id)), code);
const amend = (step: string, set: Record<string, unknown>) => must(ops.amend(step, set, meta(ops, "amend")));
interface Measures { volume_mm3: number | null; area_mm2: number; closed: boolean; bbox: { min: number[]; max: number[] }; faces: number }
const measure = (body: string, of = ops) => (must(of.read("inspect.measure", { body })) as unknown as { bodies: { measures: Measures }[] }).bodies[0]!.measures;
const volume = (body: string, of = ops) => measure(body, of).volume_mm3;
const at = (step: string, role: string) => ({ step, role });
const roles = (r: OpResult) => (r as unknown as { faces: { role: string }[] }).faces.map((f) => f.role).sort();
const box = (p: Record<string, unknown> = {}) => run("solid.box", { length: 10, width: 10, height: 10, name: "Block", ...p }).feature;
const SIX = ["+x", "+y", "+z", "-x", "-y", "-z"];
const spans = (body: string, min: number[], max: number[], of = ops) => {
  const { bbox } = measure(body, of);
  expectClose(bbox.min, min, 1e-5);
  expectClose(bbox.max, max, 1e-5);
};

beforeEach(() => {
  ops = new DesignOps(kernel, solver);
});

describe("solid.offset_face", () => {
  it("moves a face out and in, keeps its role, and follows an amend, an edit before it and a reopening", () => {
    const b = box();
    const out = run("solid.offset_face", { faces: [at(b, "+z")], distance: 2 });
    expectClose(volume("Block"), 1200);
    expect(out.changed_bodies).toEqual(["Block"]);
    expect(roles(out)).toEqual(SIX);
    amend(out.feature, { distance: -3 });
    expectClose(volume("Block"), 700);
    amend(b, { length: 20 });
    expectClose(volume("Block"), 1400);
    expectClose(volume("Block", reopened(ops)), 1400);
    must(ops.execute("timeline.suppress", { feature: out.feature }, meta(ops, "off")));
    expectClose(volume("Block"), 2000);
    must(ops.execute("timeline.suppress", { feature: out.feature, suppressed: false }, meta(ops, "on")));
    expectClose(volume("Block"), 1400);
    // Its role goes on: the next step names the moved face by this one.
    run("solid.offset_face", { faces: [at(out.feature, "+z"), at(out.feature, "+x")], distance: 1 });
    expectClose(volume("Block"), 21 * 10 * 8);
  });

  it("moves a hole's wall: outward of the material is a smaller hole", () => {
    const b = box();
    const cut = run("solid.cylinder", { diameter: 4, height: 10, base: [5, 5, 0], operation: "cut", targets: ["Block"] }).feature;
    const wall = roles(run("solid.offset_face", { faces: [at(cut, `${b}:${cut}:side`)], distance: 1 })).find((r) => r.includes("side"));
    expect(wall).toBe(`${b}:${cut}:side`);
    expectClose(volume("Block"), 1000 - Math.PI * 10);
  });

  it("moves only the picked face beside a round groove", () => {
    run("solid.cylinder", { diameter: 60, height: 20, name: "Cap" });
    const cap = ops.getState().steps.at(-1)!.stepId;
    const groove = run("solid.torus", { center: [0, 0, 20], major: 15, minor: 2, operation: "cut", targets: ["Cap"] });
    const whole = volume("Cap")!;
    const tops = roles(groove).filter((r) => r.includes("top"));
    expect(tops).toHaveLength(2);
    // A layer z = 0 to d under the top, inside or outside the groove r = 15 -+ sqrt(4 - z^2).
    const layer = (d: number, side: number) => Math.PI * (229 * d - d ** 3 / 3 + side * 30 * ((d * Math.sqrt(4 - d * d) + 4 * Math.asin(d / 2)) / 2));
    const taken = tops.map((role) => {
      const s = run("solid.offset_face", { faces: [at(groove.feature, role)], distance: -1 });
      const got = whole - volume("Cap")!;
      must(ops.retract(s.feature, meta(ops, "off")));
      return got;
    }).sort((a, b) => a - b);
    expectClose(taken, [layer(1, -1), Math.PI * 900 - layer(1, 1)], 1e-6);
    expect(cap).toBeTruthy();
  });

  it("leaves the body at 0, takes an expression, and refuses what the kernel does not reach", () => {
    must(ops.execute("parameters.add", { name: "grow", expression: "0 mm" }, meta(ops, "a parameter")));
    const b = box();
    const s = run("solid.offset_face", { faces: [at(b, "+z")], distance: "grow * 2" }).feature;
    expectClose(volume("Block"), 1000);
    must(ops.execute("parameters.change", { name: "grow", expression: "1 mm" }, meta(ops, "grow")));
    expectClose(volume("Block"), 1200);
    no("solid.offset_face", { faces: [at(s, "+z")], distance: -12 });
    no("solid.offset_face", { faces: [at(s, "nope")], distance: 1 }, "UnresolvedReference");
    no("solid.offset_face", { faces: [], distance: 1 });
    const other = box({ name: "Other", corner: [50, 0, 0] });
    expect(no("solid.offset_face", { faces: [at(s, "+z"), at(other, "+z")], distance: 1 }).what).toContain("Other");
    expectClose(volume("Block"), 1200);
  });

  it("stands on a renamed body, and in a component", () => {
    const b = box();
    const s = run("solid.offset_face", { faces: [at(b, "+z")], distance: 2 }).feature;
    amend(b, { name: "Plate" });
    expectClose(volume("Plate"), 1200);
    const part = run("component.create", { name: "Part", grounded: false }).feature;
    must(ops.execute("component.activate", { component: part }, meta(ops, "into it")));
    const inner = box({ name: "Inner" });
    run("solid.offset_face", { faces: [at(inner, "+x")], distance: 5 });
    expectClose(volume("Inner"), 1500);
    expect(s).toBeTruthy();
  });
});

describe("solid.transform_face", () => {
  it("moves a face, and tilts it about its middle", () => {
    const b = box();
    const s = run("solid.transform_face", { face: at(b, "+z"), translate: [0, 0, 2] });
    expectClose(volume("Block"), 1200);
    expect(roles(s)).toEqual(SIX);
    expectClose(volume("Block", reopened(ops)), 1200);
    // About the y axis through the middle of the face: as much is added on one side as goes on the other.
    amend(s.feature, { translate: null, axis: [0, 1, 0], angle: 20 });
    expectClose(volume("Block"), 1000);
    spans("Block", [0, 0, 0], [10, 10, 10 + 5 * Math.tan((20 * Math.PI) / 180)]);
    // About its edge x = 0 the far side goes down.
    amend(s.feature, { origin: [0, 0, 10] });
    expectClose(volume("Block"), 1000 - 500 * Math.tan((20 * Math.PI) / 180));
    // And then along z.
    amend(s.feature, { translate: [0, 0, 3] });
    expectClose(volume("Block"), 1300 - 500 * Math.tan((20 * Math.PI) / 180));
  });

  it("leaves the body at a motion of nothing, and refuses what says no motion or cannot be reached", () => {
    const b = box();
    const s = run("solid.transform_face", { face: at(b, "+z"), translate: [0, 0, 0] }).feature;
    expectClose(volume("Block"), 1000);
    // A flat face slid in its own plane is where it was.
    amend(s, { translate: [2, 0, 0] });
    expectClose(volume("Block"), 1000);
    // So is one slid far past the body.
    amend(s, { translate: [100, -5000, 0] });
    expectClose(volume("Block"), 1000);
    no("solid.transform_face", { face: at(s, "+z") });
    no("solid.transform_face", { face: at(s, "+z"), axis: [1, 0, 0], translate: [0, 0, 1] });
    no("solid.transform_face", { face: at(s, "+z"), axis: [0, 0, 0], angle: 3 });
    no("solid.transform_face", { face: at(s, "+z"), translate: [0, 0, -13] });
    // Turned upright about a line in it, it crosses its old place and meets no wall round it there.
    no("solid.transform_face", { face: at(s, "+z"), axis: [0, 1, 0], angle: 90 });
  });
});

describe("solid.replace_face", () => {
  it("puts a flat face onto a plane, straight or tilted, whichever way its normal goes", () => {
    const b = box({ height: 15 });
    const s = run("solid.replace_face", { faces: [at(b, "+z")], target: { origin: [0, 0, 20], normal: [0, 0, 1] } }).feature;
    expectClose(volume("Block"), 2000);
    for (const [normal, want] of [[[1, 0, 1], 1000], [[-1, 0, -1], 1000], [[-1, 0, 1], 2000]] as const) {
      amend(s, { target: { origin: [0, 0, 15], normal } });
      expectClose(volume("Block"), want);
      expect(measure("Block").faces).toBe(6);
    }
    // So steep that the far side goes: z = 15 - 3x meets the bottom at x = 5, and a wedge is left. Upstream refuses this.
    amend(s, { target: { origin: [0, 0, 15], normal: [3, 0, 1] } });
    expectClose(volume("Block"), 375);
    expect(measure("Block").faces).toBe(5);
    // A plane that leaves nothing of the body, or does not meet its sides.
    must(ops.retract(s, meta(ops, "off")));
    no("solid.replace_face", { faces: [at(b, "+z")], target: { origin: [0, 0, -5], normal: [0, 0, 1] } });
    no("solid.replace_face", { faces: [at(b, "+z")], target: "XZ" });
    expectClose(volume("Block"), 1500);
  });

  it("follows a construction plane and another body's face", () => {
    const b = box();
    const p = run("construct.plane.offset", { base: "XY", offset: 14 }).feature;
    const s = run("solid.replace_face", { faces: [at(b, "+z")], target: p }).feature;
    expectClose(volume("Block"), 1400);
    amend(p, { offset: 12 });
    expectClose(volume("Block"), 1200);
    const other = box({ name: "Tall", corner: [50, 0, 0], height: 30 });
    must(ops.retract(s, meta(ops, "off")));
    const on = run("solid.replace_face", { faces: [at(b, "+z")], target_face: at(other, "+z") }).feature;
    expectClose(volume("Block"), 3000);
    amend(other, { height: 25 });
    expectClose(volume("Block"), 2500);
    expectClose(volume("Block", reopened(ops)), 2500);
    expectClose(volume("Tall"), 2500);
    no("solid.replace_face", { faces: [at(on, "+z")] });
    no("solid.replace_face", { faces: [at(on, "+z")], target: "XY", target_face: at(other, "+z") });
    const rod = run("solid.cylinder", { diameter: 6, height: 10, base: [100, 0, 0], name: "Rod" }).feature;
    expect(no("solid.replace_face", { faces: [at(rod, "side")], target: "XY" }).what).toMatch(/flat|plan/);
    expect(no("solid.replace_face", { faces: [at(on, "+z")], target_face: at(rod, "side") }).what).toMatch(/flat|plan/);
  });
});

describe("face.delete", () => {
  it("takes a hole, a round and a pocket off a body and closes it", () => {
    const b = box();
    const cut = run("solid.cylinder", { diameter: 4, height: 10, base: [5, 5, 0], operation: "cut", targets: ["Block"] }).feature;
    const s = run("face.delete", { faces: [at(cut, `${b}:${cut}:side`)] });
    expectClose(volume("Block"), 1000);
    expect(measure("Block").faces).toBe(6);
    const round = run("solid.fillet", { edges: [at(s.feature, `${b}:+x|${b}:+z`)], radius: 2 });
    const blend = roles(round).find((r) => r.includes("blend"))!;
    run("face.delete", { faces: [at(round.feature, blend)] });
    expectClose(volume("Block"), 1000);
    expectClose(volume("Block", reopened(ops)), 1000);
  });

  it("leaves a surface body of the same name when it does not heal", () => {
    const b = box();
    const s = run("face.delete", { faces: [at(b, "+z")], heal: false });
    const m = measure("Block");
    expect(m.closed).toBe(false);
    expect(m.volume_mm3).toBeNull();
    expectClose(m.area_mm2, 500);
    expect(roles(s)).toEqual(SIX.filter((r) => r !== "+z"));
    expect(no("face.delete", { faces: SIX.filter((r) => r !== "+z").map((r) => at(s.feature, r)), heal: false }).what).toMatch(/face/);
  });

  it("refuses a gap the other faces do not close, and changes nothing", () => {
    const b = box();
    no("face.delete", { faces: [at(b, "+z")] });
    expectClose(volume("Block"), 1000);
  });
});

/** A finished sketch on `plane` of the lines through each list of points, and its circles. */
function sketch(plane: string, lines: number[][][], circles: { center: number[]; diameter: number }[] = []): string {
  const s = run("sketch.create", { plane }).feature;
  for (const points of lines) run("sketch.line", { points });
  for (const c of circles) run("sketch.circle.center", c);
  run("sketch.finish", {});
  return s;
}
const areas = (body: string) => (must(ops.read("model.faces", { body })) as unknown as { faces: { face: { role: string }; area: number }[] }).faces;
const areaOf = (body: string, has: string) => areas(body).filter((f) => f.face.role.includes(has)).map((f) => f.area).sort((a, b) => a - b);

describe("solid.split_face", () => {
  it("cuts a face by a plane, by another face's surface, and keeps the shape", () => {
    const b = box();
    const s = run("solid.split_face", { faces: [at(b, "+z")], plane: { origin: [3, 0, 0], normal: [1, 0, 0] } });
    expectClose(volume("Block"), 1000);
    expectClose(areaOf("Block", "+z"), [30, 70]);
    expect(roles(s).filter((r) => r.startsWith("+z")).length).toBe(2);
    expectClose(areaOf("Block", "+x"), [100]);
    const other = box({ name: "Step", corner: [50, 5, 0] });
    run("solid.split_face", { faces: [at(s.feature, "+x")], tool: at(other, "-y") });
    expectClose(areaOf("Block", "+x"), [50, 50]);
    // The tool's surface follows its body.
    amend(other, { corner: [50, 2, 0] });
    expectClose(areaOf("Block", "+x"), [20, 80]);
    expect(no("solid.split_face", { faces: [at(s.feature, "-x")], plane: { origin: [3, 0, 0], normal: [1, 0, 0] } }).what).toMatch(/cross/);
    no("solid.split_face", { faces: [at(s.feature, "-x")] });
    no("solid.split_face", { faces: [at(s.feature, "-x")], plane: "XY", tool: at(other, "-y") });
    no("solid.split_face", { faces: [at(s.feature, "-x")], plane: "XY", loops: true });
  });

  it("cuts by a sketch's curves, an open one carried on, and by its loops alone", () => {
    const b = box();
    const line = sketch("XY", [[[4, 4], [6, 4]]]);
    const s = run("solid.split_face", { faces: [at(b, "+z")], sketch: line }).feature;
    expectClose(areaOf("Block", "+z"), [40, 60]);
    must(ops.retract(s, meta(ops, "off")));
    const square = sketch("XY", [[[2, 2], [5, 2]], [[5, 2], [5, 5]], [[5, 5], [2, 5]], [[2, 5], [2, 2]]], [{ center: [7.5, 7.5], diameter: 2 }]);
    // Each line on its own runs on to the edges: a grid of nine, and the circle inside its last.
    const grid = run("solid.split_face", { faces: [at(b, "+z")], sketch: square }).feature;
    expectClose(areaOf("Block", "+z"), [Math.PI, 4, 6, 6, 9, 10, 10, 15, 15, 25 - Math.PI]);
    amend(grid, { loops: true });
    expectClose(areaOf("Block", "+z"), [Math.PI, 9, 91 - Math.PI]);
    expectClose(volume("Block"), 1000);
    const again = reopened(ops);
    expect(measure("Block", again).faces).toBe(8);
    must(ops.retract(grid, meta(ops, "off")));
    // A cylinder's side, cut where the lines go in along z.
    const rod = run("solid.cylinder", { diameter: 8, height: 11.5, base: [30, 0, 0], name: "Rod" }).feature;
    const rays = sketch("XY", [[[30, 0], [36, 0]], [[30, 0], [30, 6]]]);
    run("solid.split_face", { faces: [at(rod, "side")], sketch: rays, loops: true });
    const side = areaOf("Rod", "side");
    expectClose(side.reduce((a, x) => a + x, 0), Math.PI * 8 * 11.5);
    expectClose(side[0]!, Math.PI * 2 * 11.5);
  });

  it("cuts by 3D curves, and by a sketch's curves along another way", () => {
    const b = box();
    run("sketch.create3d", { name: "Wire" });
    const wires = (run("sketch.line3d", { points: [[3, 0, 10], [3, 10, 10]] }) as unknown as { created: { wires: string[] } }).created.wires;
    run("sketch.finish", {});
    expect(roles(run("solid.split_face", { faces: [at(b, "+z")], sketch: "Wire", wires }))).toEqual(["+x", "+y", "+z", "+z#2", "-x", "-y", "-z"]);
    no("solid.split_face", { faces: [at(b, "+x")], sketch: "Wire", wires: ["nothing"] });
    must(ops.undo(meta(ops, "the other way")));
    // A line halfway up, above the ground plane: along that plane's normal it meets no side, along x it does.
    const half = run("construct.plane.offset", { base: "XY", offset: 5 }).feature;
    const line = sketch(half, [[[0, 0], [0, 10]]]);
    no("solid.split_face", { faces: [at(b, "+x")], sketch: line });
    expect(roles(run("solid.split_face", { faces: [at(b, "+x")], sketch: line, direction: [1, 0, 0] }))).toEqual(["+x", "+x#2", "+y", "+z", "-x", "-y", "-z"]);
    expectClose(volume("Block"), 1000);
  });

  it("cuts faces of several bodies at once", () => {
    const a = box({ name: "A" }), c = box({ name: "C", corner: [0, 20, 0] });
    const r = run("solid.split_face", { faces: [at(a, "+z"), at(c, "+z")], plane: { origin: [5, 0, 0], normal: [1, 0, 0] } });
    expect([...r.changed_bodies].sort()).toEqual(["A", "C"]);
    for (const body of ["A", "C"]) expectClose(areaOf(body, "+z"), [50, 50]);
  });
});

describe("solid.scale", () => {
  it("scales about the origin, a point, the centre, a corner and a face, by one factor or three", () => {
    const b = box();
    const s = run("solid.scale", { bodies: ["Block"], factor: 2 });
    expectClose(volume("Block"), 8000);
    spans("Block", [0, 0, 0], [20, 20, 20]);
    expect(roles(s)).toEqual(SIX);
    amend(s.feature, { factor: null, factors: [1, 2, 0.5] });
    spans("Block", [0, 0, 0], [10, 20, 5]);
    amend(s.feature, { origin: [10, 0, 0], factors: [2, 1, 1] });
    spans("Block", [-10, 0, 0], [10, 10, 10]);
    amend(s.feature, { origin: null, about: "centre" });
    spans("Block", [-5, 0, 0], [15, 10, 10]);
    amend(s.feature, { about: { face: at(b, "+x") } });
    spans("Block", [-10, 0, 0], [10, 10, 10]);
    amend(s.feature, { about: { edge: at(b, "+x|+z") }, factors: [2, 2, 2] });
    spans("Block", [-10, -5, -10], [10, 15, 10]);
    expectClose(volume("Block", reopened(ops)), 8000);
    no("solid.scale", { bodies: ["Block"] });
    no("solid.scale", { bodies: ["Block"], factor: 0 });
    no("solid.scale", { bodies: ["Block"], factor: -1 });
    no("solid.scale", { bodies: ["Block"], factor: 2, factors: [1, 1, 1] });
    no("solid.scale", { bodies: ["Nope"], factor: 2 });
  });

  it("reaches the size asked for, and keeps it as factors when the bodies change (upstream #41676)", () => {
    const b = box({ length: 40, width: 20, height: 10 });
    const s = run("solid.scale", { bodies: ["Block"], size: [100, null, 5] }).feature;
    spans("Block", [0, 0, 0], [100, 20, 5]);
    amend(s, { size: [60, 30, null] });
    spans("Block", [0, 0, 0], [60, 30, 10]);
    amend(b, { length: 60 });
    spans("Block", [0, 0, 0], [90, 30, 10]);
    spans("Block", [0, 0, 0], [90, 30, 10], reopened(ops));
    must(ops.retract(s, meta(ops, "off")));
    amend(b, { length: 40 });
    box({ name: "Far", length: 20, width: 5, height: 5, corner: [60, 0, 0] });
    run("solid.scale", { bodies: ["Block", "Far"], size: [160, null, null] });
    spans("Block", [0, 0, 0], [80, 20, 10]);
    spans("Far", [120, 0, 0], [160, 5, 5]);
    no("solid.scale", { bodies: ["Block"], size: [null, null, null] });
    no("solid.scale", { bodies: ["Block"], size: [0, null, null] });
  });

  it("drops the record of a thread, which is no standard one any more", () => {
    box({ length: 20, width: 20 });
    run("solid.hole", { position: [10, 10, 10], direction: [0, 0, -1], thread: "M6", targets: ["Block"] });
    expect((must(ops.read("model.threads", {})) as unknown as { threads: unknown[] }).threads).toHaveLength(1);
    const s = run("solid.scale", { bodies: ["Block"], factor: 2 });
    expect(s.warnings.join()).toMatch(/thread/);
    expect((must(ops.read("model.threads", {})) as unknown as { threads: unknown[] }).threads).toHaveLength(0);
    amend(s.feature, { factor: 1 });
    expect((must(ops.read("model.threads", {})) as unknown as { threads: unknown[] }).threads).toHaveLength(1);
  });
});

describe("solid.bounding_solid", () => {
  it("encloses every body, or those named, with margins, and follows them", () => {
    const b = box();
    run("solid.sphere", { diameter: 6, center: [30, 0, 0], name: "Ball" });
    const s = run("solid.bounding_solid", { name: "Case" });
    expect(s.created_bodies).toEqual(["Case"]);
    spans("Case", [0, -3, -3], [33, 10, 10]);
    expect(roles(s)).toEqual(SIX);
    amend(b, { length: 50 });
    spans("Case", [0, -3, -3], [50, 10, 10]);
    amend(s.feature, { margin: 2 });
    spans("Case", [-2, -5, -5], [52, 12, 12]);
    amend(s.feature, { margin: null, margins: [1, 2, 3, 4, 5, -6], bodies: ["Block"] });
    spans("Case", [-1, -3, -5], [52, 14, 4]);
    spans("Case", [-1, -3, -5], [52, 14, 4], reopened(ops));
    // A box made later is not enclosed by one that stands before it, and the case has a name of its own.
    amend(s.feature, { name: "Stock" });
    expectClose(volume("Stock"), 53 * 17 * 9);
    no("solid.bounding_solid", { bodies: ["Block"], margin: -30 });
    no("solid.bounding_solid", { bodies: ["Block"], margin: 1, margins: [1, 1, 1, 1, 1, 1] });
  });

  it("refuses an empty component, and boxes a component's bodies along its own axes", () => {
    no("solid.bounding_solid", {});
    const part = run("component.create", { name: "Part", grounded: false }).feature;
    must(ops.execute("component.activate", { component: part }, meta(ops, "into it")));
    box({ name: "Inner" });
    must(ops.execute("component.activate", { component: "root" }, meta(ops, "out")));
    must(ops.execute("occurrence.move", { occurrence: "Part:1", axis: [0, 0, 1], angle: 45 }, meta(ops, "turn it")));
    box({ name: "Outer", corner: [100, 0, 0] });
    must(ops.execute("component.activate", { component: part }, meta(ops, "into it")));
    run("solid.bounding_solid", { margin: 1, name: "Case" });
    expectClose(volume("Case"), 12 ** 3);
    no("solid.bounding_solid", { bodies: ["Outer"] });
  });
});

describe("body.repair", () => {
  it("closes an open body when asked to, and says what it found", () => {
    const b = box();
    no("body.repair", { body: "Block" });
    const open = run("face.delete", { faces: [at(b, "+z")], heal: false }).feature;
    expect(no("body.repair", { body: "Block" }).what).toMatch(/patching/);
    const s = run("body.repair", { body: "Block", patch_holes: true });
    expectClose(volume("Block"), 1000);
    expect(roles(s)).toEqual([...SIX.filter((r) => r !== "+z"), `${s.feature}:patch`].sort());
    expect(s.repair).toMatchObject({ before: { closed: false, faces: 5, open_edges: 4 }, after: { closed: true, faces: 6, open_edges: 0 }, patched: 1, holes: [], faulty_faces: [] });
    expectClose(s.repair!.after.volume_mm3!, 1000);
    expectClose(volume("Block", reopened(ops)), 1000);
    must(ops.retract(open, meta(ops, "it is whole")));
    expect(ops.getState().steps.find((x) => x.stepId === s.feature)!.status).toBe("failed");
  });
});

describe("a step on a finished body, as the design changes round it", () => {
  it("is in conflict when its face goes, and a pick of another face settles it", () => {
    const b = box();
    const cut = run("solid.cylinder", { diameter: 4, height: 10, base: [5, 5, 0], operation: "cut", targets: ["Block"] }).feature;
    const s = run("solid.offset_face", { faces: [at(cut, `${b}:${cut}:side`)], distance: 1 }).feature;
    amend(cut, { base: [5, 5, 50] });
    const now = ops.getState().steps.find((x) => x.stepId === s)!;
    expect(now.status).not.toBe("ok");
    amend(s, { faces: [at(b, "+z")] });
    expectClose(volume("Block"), 1100);
  });

  it("asks for another face where its own went, and keeps the answer", () => {
    const b = box();
    const post = run("solid.cylinder", { diameter: 4, height: 12, base: [5, 5, 0], operation: "join", targets: ["Block"] }).feature;
    const s = run("solid.offset_face", { faces: [at(post, `${b}:${post}:top`)], distance: 1 }).feature;
    expectClose(volume("Block"), 1000 + 12 * Math.PI);
    amend(post, { height: 5 });
    const conflict = ops.getState().conflicts.find((c) => c.ownerStep === s)!;
    expect(conflict).toBeDefined();
    refused(ops.resolve(conflict.conflictKey, { rebind: { step: b, role: "nothing" } }, meta(ops, "no face")), "UnresolvedReference");
    must(ops.resolve(conflict.conflictKey, { rebind: at(b, "+x") }, meta(ops, "the front")));
    expectClose(volume("Block"), 1100);
    expectClose(measure("Block").bbox.max[0]!, 11, 1e-5);
    expectClose(volume("Block", reopened(ops)), 1100);
  });

  it("keeps its bodies through a rename, and names them as they are now", () => {
    const b = box();
    const s = run("solid.scale", { bodies: ["Block"], factor: 2 }).feature;
    amend(b, { name: "Plate" });
    box({ name: "Block", corner: [100, 0, 0] });
    expectClose(volume("Plate"), 8000);
    expectClose(volume("Block"), 1000);
    amend(s, { factor: 3 });
    expectClose(volume("Plate"), 27000);
    expectClose(volume("Block"), 1000);
    expectClose(volume("Plate", reopened(ops)), 27000);
  });

  it("takes faces, edges and looks of the steps after it", () => {
    const b = box();
    const s = run("solid.transform_face", { face: at(b, "+z"), translate: [0, 0, 5] }).feature;
    run("solid.fillet", { edges: [at(s, "+x|+z")], radius: 2 });
    expectClose(volume("Block"), 1500 - (4 - Math.PI) * 10);
    amend(s, { translate: [0, 0, 10] });
    expectClose(volume("Block"), 2000 - (4 - Math.PI) * 10);
  });
});

describe("solid.align", () => {
  const A = () => box({ name: "A" });
  const B = () => box({ name: "B", corner: [50, 0, 0] });
  const places = (params: Record<string, unknown>, body: string, min: number[], max: number[]) => {
    const step = run("solid.align", params).feature;
    spans(body, min, max);
    spans(body, min, max, reopened(ops));
    must(ops.retract(step, meta(ops, "off")));
  };

  it("lays a face on a face, turned over where both look the same way, moving along its normal alone", () => {
    const a = A(), b = B();
    const s = run("solid.align", { bodies: ["B"], from: { face: at(b, "+z") }, to: { face: at(a, "+z") } });
    spans("B", [50, 0, 10], [60, 10, 20]);
    expect(roles(s)).toEqual(SIX);
    expectClose((must(ops.read("model.faces", { body: "B" })) as unknown as { faces: { face: { role: string }; plane_normal: number[] }[] }).faces.find((f) => f.face.role === "+z")!.plane_normal, [0, 0, -1]);
    amend(s.feature, { flip: true });
    spans("B", [50, 0, 0], [60, 10, 10]);
    amend(s.feature, { flip: null, to: { face: at(a, "+z"), middle: true } });
    spans("B", [0, 0, 10], [10, 10, 20]);
    // It follows what it lies on.
    amend(a, { height: 25 });
    spans("B", [0, 0, 25], [10, 10, 35]);
    spans("B", [0, 0, 25], [10, 10, 35], reopened(ops));
    // And the next step takes its faces where they are now.
    run("solid.offset_face", { faces: [at(s.feature, "-z")], distance: 5 });
    spans("B", [0, 0, 25], [10, 10, 40]);
  });

  it("moves points, along chosen axes alone", () => {
    A();
    const where = (axes?: boolean[]) => ({ bodies: ["A"], from: [0, 0, 0], to: [50, 20, 30], ...(axes ? { axes } : {}) });
    const cube = (p: number[]) => [p, p.map((x) => x + 10)] as const;
    for (const [axes, at] of [[undefined, [50, 20, 30]], [[false, false, true], [0, 0, 30]], [[true, false, false], [50, 0, 0]], [[true, true, true], [50, 20, 30]]] as const) places(where(axes as boolean[] | undefined), "A", ...cube([...at]));
    no("solid.align", where([false, false, false]));
    expect(no("solid.align", { ...where(), flip: true }).what).toMatch(/flip/);
    expect(no("solid.align", { ...where(), angle: 30 }).what).toMatch(/angle/);
    expect(no("solid.align", { ...where(), coaxial: true }).what).toMatch(/coaxial/);
  });

  it("takes planes and the origin, and follows a plane that moves", () => {
    const c = box({ name: "C", corner: [50, 0, 20] });
    places({ bodies: ["C"], from: { face: at(c, "-z") }, to: { plane: "XY" } }, "C", [50, 0, 0], [60, 10, 10]);
    places({ bodies: ["C"], from: { face: at(c, "+z") }, to: { plane: "XY" } }, "C", [50, 0, 0], [60, 10, 10]);
    places({ bodies: ["C"], from: { vertex: at(c, "+y|-x|-z") }, to: "origin" }, "C", [0, -10, 0], [10, 0, 10]);
    places({ bodies: ["C"], from: { plane: "XY" }, to: [0, 0, 7] }, "C", [50, 0, 27], [60, 10, 37]);
    const shelf = run("construct.plane.offset", { base: "XY", offset: 30, name: "Shelf" }).feature;
    run("solid.align", { bodies: ["C"], from: { face: at(c, "-z") }, to: { plane: "Shelf" } });
    spans("C", [50, 0, 30], [60, 10, 40]);
    amend(shelf, { offset: 45 });
    spans("C", [50, 0, 45], [60, 10, 55]);
    no("solid.align", { bodies: ["C"], from: [0, 0, 0], to: { plane: "Nowhere" } });
  });

  it("lines round edges up, face to face, flush and on one axis (upstream's drilled plate and block)", () => {
    const plate = run("solid.box", { length: 29, width: 12, height: 5, corner: [0, -7, -5], name: "Plate" }).feature;
    const bore = run("solid.cylinder", { diameter: 8, height: 5, base: [14.5, -1, -5], operation: "cut", targets: ["Plate"] }).feature;
    const block = run("solid.box", { length: 60, width: 40, height: 10, corner: [25, 20, 0], name: "Block" }).feature;
    const hole = run("solid.cylinder", { diameter: 10, height: 10, base: [35, 30, 0], operation: "cut", targets: ["Block"] }).feature;
    const rim = (r: string, body: string, cut: string, f: string) => ({ edge: at(r, `${body}:${f}|${body}:${cut}:side`) });
    const from = rim(hole, block, hole, "+z"), to = rim(bore, plate, bore, "+z");
    places({ bodies: ["Block"], from, to }, "Block", [-35.5, -11, 0], [24.5, 29, 10]);
    places({ bodies: ["Block"], from, to, flip: true }, "Block", [4.5, -11, -10], [64.5, 29, 0]);
    places({ bodies: ["Block"], from, to, coaxial: true }, "Block", [4.5, -11, 0], [64.5, 29, 10]);
    places({ bodies: ["Block"], from, to, coaxial: true, flip: true }, "Block", [-35.5, -11, 10], [24.5, 29, 20]);
    // A cylinder's own face says the axis too.
    places({ bodies: ["Block"], from: { face: at(hole, `${block}:${hole}:side`) }, to, coaxial: true }, "Block", [4.5, -11, 0], [64.5, 29, 10]);
    places({ bodies: ["Block"], from, to: { face: at(plate, "+z") } }, "Block", [-15, 20, 0], [45, 60, 10]);
    // A side that faces no way keeps the turn; `flip` turns it over.
    const corner = { vertex: at(block, "-x|-y|-z") };
    places({ bodies: ["Block"], from: corner, to }, "Block", [14.5, -1, 0], [74.5, 39, 10]);
    places({ bodies: ["Block"], from: corner, to, flip: true }, "Block", [-45.5, -1, -10], [14.5, 39, 0]);
    expect(no("solid.align", { bodies: ["Block"], from: { face: at(hole, `${block}:${hole}:side`) }, to }).what).toMatch(/not flat/);
    no("solid.align", { bodies: ["Block"], from, to: { face: at(plate, "+z") }, coaxial: true });
  });

  it("matches whole frames, or some of their directions alone", () => {
    run("solid.box", { length: 10, width: 4, height: 2, name: "Tab" });
    const frame = (origin: number[], x: number[], z: number[]) => ({ frame: { origin, x, z } });
    const base = { bodies: ["Tab"], flip: true };
    places({ ...base, from: frame([0, 0, 0], [1, 0, 0], [0, 0, 1]), to: frame([30, 10, 5], [0, 1, 0], [0, 0, 1]) }, "Tab", [30, 10, 5], [40, 14, 7]);
    places({ ...base, from: frame([0, 0, 0], [1, 0, 0], [0, 0, 1]), to: frame([30, 10, 5], [0, 1, 0], [0, 0, 1]), match_axes: Array(6).fill(true) }, "Tab", [26, 10, 5], [30, 20, 7]);
    const turned = { ...base, from: frame([0, 0, 0], [0, 1, 0], [0, 0, 1]), to: frame([30, 10, 5], [-1, 0, 0], [0, 0, 1]) };
    places({ ...turned, match_axes: [true, false, false, false, false, false] }, "Tab", [0, 10, 0], [10, 14, 2]);
    places({ ...turned, match_axes: [false, false, false, false, false, true] }, "Tab", [-4, 0, 0], [0, 10, 2]);
    places({ ...base, from: frame([0, 0, 0], [0, 0, 1], [1, 0, 0]), to: frame([30, 10, 5], [0, 0, 1], [0, 1, 0]), match_axes: [false, false, false, true, false, false] }, "Tab", [-4, 0, 0], [0, 10, 2]);
    for (const match_axes of [Array(6).fill(false), [true], "x"]) no("solid.align", { ...turned, match_axes });
    no("solid.align", { ...turned, from: [0, 0, 0], match_axes: Array(6).fill(true) });
  });

  it("goes onto a sketch's circle and point, and follows them", () => {
    const b = box({ name: "B", corner: [50, 0, 20], width: 20 });
    const s = run("sketch.create", { plane: "XY", name: "S" }).feature;
    const circle = run("sketch.circle.center", { center: [0, 5], radius: 3 }), ring = (circle as unknown as { created: { curves: string[] } }).created.curves[0]!;
    run("sketch.finish", {});
    const a = run("solid.align", { bodies: ["B"], from: { face: at(b, "-z"), middle: true }, to: { sketch: "S", curve: ring } }).feature;
    spans("B", [-5, -5, 0], [5, 15, 10]);
    amend(circle.feature, { center: [30, 5] });
    spans("B", [25, -5, 0], [35, 15, 10]);
    spans("B", [25, -5, 0], [35, 15, 10], reopened(ops));
    amend(circle.feature, { center: [0, 5] });
    amend(a, { angle: 90 });
    spans("B", [-10, 0, 0], [10, 10, 10]);
    expect(ops.getState().steps.find((x) => x.stepId === a)!.status).toBe("ok");
    no("solid.align", { bodies: ["B"], from: [0, 0, 0], to: { sketch: s, curve: "zz" } });
    no("solid.align", { bodies: ["B"], from: [0, 0, 0], to: { sketch: "Nope", point: "p1" } }, "UnresolvedReference");
    no("solid.align", { bodies: ["B"], from: [0, 0, 0], to: { sketch: s } });
  });

  it("refuses a start that stays and a target that moves, and moves several bodies as one", () => {
    const a = A(), b = B(), c = box({ name: "C", corner: [50, 0, 20] });
    expect(no("solid.align", { bodies: ["B"], from: { face: at(a, "+z") }, to: [0, 0, 100] }).what).toMatch(/A, which is not moved/);
    expect(no("solid.align", { bodies: ["B"], from: { face: at(b, "-z") }, to: { face: at(b, "+z") } }).what).toMatch(/B, a body that moves/);
    const s = run("solid.align", { bodies: ["B", "C"], from: { face: at(b, "-z"), middle: true }, to: { face: at(a, "+z"), middle: true } });
    spans("B", [0, 0, 10], [10, 10, 20]);
    spans("C", [0, 0, 30], [10, 10, 40]);
    // Faces of several moved bodies are told apart by what made each.
    run("solid.offset_face", { faces: [at(s.feature, `${c}:+z`)], distance: 1 });
    spans("C", [0, 0, 30], [10, 10, 41]);
    amend(s.feature, { bodies: ["B"] });
    spans("B", [0, 0, 10], [10, 10, 20]);
    spans("C", [50, 0, 20], [60, 10, 30]);
  });
});
