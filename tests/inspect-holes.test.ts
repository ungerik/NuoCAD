// inspect.holes and inspect.hole_stacks (docs/plans/2027-01-01-agent-cad-commands.md, "Geometry queries"), called as an
// agent calls them, against the holes of upstream's tests (crates/engine/tests/unit/cmd/holes_tests.rs and
// hole_stacks_tests.rs at ca999a7d371d): each was drilled to known sizes, which the exact faces must give back.

import { describe, expect, it } from "vitest";
import { DesignOps, type OpResult } from "../src/ops/cadops.js";
import { REGISTRY } from "../src/ops/commands/index.js";
import { validate } from "../src/ops/schema.js";
import { kernel, meta, must, refused, solver } from "./support.js";

type Reply = OpResult & Record<string, any>;
const fresh = () => new DesignOps(kernel, solver);
const run = (ops: DesignOps, command: string, params: Record<string, unknown>) => must(ops.execute(command, params, meta(ops, command))) as Reply;
const read = (ops: DesignOps, command: string, params: Record<string, unknown> = {}) => {
  const r = must(ops.read(command, params)) as any;
  expect(validate(command, REGISTRY.get(command)!.result!, r)).toBeNull();
  return r;
};
const no = (ops: DesignOps, command: string, params: Record<string, unknown>, code = "BadParams") => refused(ops.read(command, params), code as never).what;

/** A 60 × 40 × 10 plate. */
function plate(z = 0, name = "Plate", ops = fresh()) {
  run(ops, "solid.box", { corner: [0, 0, z], length: 60, width: 40, height: 10, name });
  return ops;
}
const drill = (ops: DesignOps, params: Record<string, unknown>) => run(ops, "solid.hole", { targets: ["Plate"], ...params });
const holes = (ops: DesignOps, params: Record<string, unknown> = {}) => read(ops, "inspect.holes", params);

describe("inspect.holes", () => {
  it("gives a plate's plain, tapped, countersunk and counterbored holes with the sizes they were drilled to", () => {
    const ops = plate();
    const plain = drill(ops, { position: [10, 10, 10], diameter: 6 }).feature!;
    drill(ops, { position: [20, 10, 10], thread: "M6", depth: 8 });
    drill(ops, { position: [30, 10, 10], diameter: 5, type: "countersink", cs_diameter: 10, cs_angle: 90 });
    drill(ops, { position: [40, 10, 10], diameter: 5, type: "counterbore", cb_diameter: 9, cb_depth: 4 });
    drill(ops, { position: [50, 10, 10], clearance: "M5", fit: "close" });
    const r = holes(ops);
    expect(r.holes).toMatchObject([
      { body: "Plate", center: [10, 10, 10], axis: [0, 0, -1], diameter: 6, depth: 10, through: true, source_feature: { id: plain }, normal_deviation_deg: 0, off_normal: false },
      { center: [20, 10, 10], depth: 8, through: false, thread: { designation: "M6", hand: "right", modeled: false } },
      { center: [30, 10, 10], diameter: 5, depth: 10, through: true, countersink: { diameter: 10, angle_deg: 90 } },
      { center: [40, 10, 10], diameter: 5, depth: 10, counterbore: { diameter: 9, depth: 4 } },
      { center: [50, 10, 10], diameter: 5.3, clearance: { size: "M5", fit: "close" } },
    ]);
    expect(r.holes.filter((h: any) => h.stages)).toEqual([]);
    expect(r.groups.map((g: any) => [g.quantity, g.holes])).toEqual([[1, [0]], [1, [1]], [1, [2]], [1, [3]], [1, [4]]]);
    expect(r).toMatchObject({ angle_tolerance_deg: 0.001, unchecked: [] });
    expect(r).not.toHaveProperty("outside_within");
  });

  it("gives a stepped hole's whole profile, and a countersunk head's recess", () => {
    const ops = plate();
    drill(ops, { position: [30, 20, 10], diameter: 5, type: "countersink", cs_diameter: 10, cs_angle: 90, head_clearance: 1 });
    const [h] = holes(ops).holes;
    expect(h).toMatchObject({ countersink: { diameter: 10, angle_deg: 90 }, counterbore: { diameter: 10, depth: 1 }, diameter: 5, depth: 10 });
    // Three widths, which no other field tells of.
    const steps = plate();
    for (const [diameter, height] of [[12, 3], [8, 6], [4, 10]]) run(steps, "solid.cylinder", { diameter, height, base: [30, 20, 10 - height!], operation: "cut", targets: ["Plate"] });
    expect(holes(steps).holes).toMatchObject([{ center: [30, 20, 10], diameter: 4, depth: 10, counterbore: { diameter: 12, depth: 3 }, stages: [{ kind: "cylinder", from: 0, to: 3, diameter: 12 }, { kind: "cylinder", from: 3, to: 6, diameter: 8 }, { kind: "cylinder", from: 6, to: 10, diameter: 4 }] }]);
  });

  it("says a hole that leans, unless the tolerance takes it as square", () => {
    const ops = plate();
    const lean = (15 * Math.PI) / 180;
    drill(ops, { position: [30, 20, 10], diameter: 5, direction: [Math.sin(lean), 0, -Math.cos(lean)] });
    const [h] = holes(ops).holes;
    expect(h).toMatchObject({ through: true, normal_deviation_deg: 15, off_normal: true });
    expect(holes(ops, { angle_tolerance_deg: 20 })).toMatchObject({ angle_tolerance_deg: 20, holes: [{ normal_deviation_deg: 15, off_normal: false }] });
    expect(no(ops, "inspect.holes", { angle_tolerance_deg: -1 })).toContain("0 to 180");
  });

  it("finds holes that were only cut, counts a pattern as one group, and tells a drill's point from the depth", () => {
    const ops = plate();
    const cut = run(ops, "solid.cylinder", { diameter: 6, height: 20, base: [10, 20, -1], operation: "cut", targets: ["Plate"] }).feature!;
    expect(holes(ops).holes).toMatchObject([{ center: [10, 20, 10], axis: [0, 0, -1], depth: 10, through: true, source_feature: { id: cut } }]);
    run(ops, "solid.pattern.rectangular", { features: [cut], dir1: [1, 0, 0], count1: 3, spacing1: 15 });
    expect(holes(ops).groups).toMatchObject([{ quantity: 3, holes: [0, 1, 2], diameter: 6 }]);
    drill(ops, { position: [30, 32, 10], diameter: 5, depth: 6, type: "drilled", tip_angle: 118 });
    const blind = holes(ops).holes.find((h: any) => !h.through);
    expect(blind).toMatchObject({ center: [30, 32, 10], diameter: 5, depth: 6 });
    expect(blind).not.toHaveProperty("stages");
  });

  it("keeps a hole that a keyway or an edge breaks into, and leaves out a half round and a shaft", () => {
    const ops = plate();
    drill(ops, { position: [20, 20, 10], diameter: 8 });
    run(ops, "solid.box", { corner: [19, 20, -1], length: 2, width: 6, height: 12, operation: "cut", targets: ["Plate"] });
    drill(ops, { position: [1.5, 10, 10], diameter: 5 });
    drill(ops, { position: [60, 10, 10], diameter: 5 });
    run(ops, "solid.cylinder", { diameter: 10, height: 5, base: [45, 25, 10], operation: "join", targets: ["Plate"] });
    expect(holes(ops).holes.map((h: any) => [h.center, h.diameter])).toEqual([[[1.5, 10, 10], 5], [[20, 20, 10], 8]]);
  });

  it("gives a hole through two fins as two", () => {
    const ops = plate();
    run(ops, "solid.box", { corner: [0, 0, 12], length: 60, width: 40, height: 10, name: "Fin" });
    run(ops, "solid.box", { corner: [0, 0, 9], length: 5, width: 40, height: 4, operation: "join", targets: ["Plate", "Fin"] });
    run(ops, "solid.cylinder", { diameter: 6, height: 30, base: [30, 20, -2], operation: "cut" });
    expect(holes(ops).holes.map((h: any) => [h.center, h.depth, h.through])).toEqual([[[30, 20, 10], 10, true], [[30, 20, 22], 10, true]]);
  });

  it("gives a modelled thread's hole as one, with its thread", () => {
    const ops = plate();
    const made = drill(ops, { position: [30, 20, 10], thread: "M4", modeled: true }).feature!;
    const r = holes(ops);
    expect(r.holes).toHaveLength(1);
    expect(r.holes[0]).toMatchObject({ depth: 10, through: true, thread: { designation: "M4", hand: "right", modeled: true }, source_feature: { id: made } });
    expect(r.holes[0].diameter).toBeCloseTo(4 - 1.25 * 0.7 * (Math.sqrt(3) / 2), 6);
  });

  it("swaps a mirrored thread's hand, groups by specification and keeps to a box", () => {
    const ops = plate();
    drill(ops, { position: [10, 10, 10], thread: "M6", depth: 8 });
    drill(ops, { position: [50, 30, 10], diameter: 6 });
    run(ops, "solid.mirror", { bodies: ["Plate"], plane: { origin: [-5, 0, 0], normal: [1, 0, 0] } });
    const r = holes(ops);
    expect(r.holes.filter((h: any) => h.thread).map((h: any) => [h.center[0], h.thread.hand])).toEqual([[10, "right"], [-20, "left"]]);
    expect(r.groups.map((g: any) => g.quantity).sort()).toEqual([1, 1, 2]);
    expect(holes(ops, { within: { min: [0, 0, 10], max: [10, 10, 10] } })).toMatchObject({ holes: [{ center: [10, 10, 10] }], outside_within: 3 });
    expect(holes(ops, { body: "Plate" }).holes).toHaveLength(2);
    expect(no(ops, "inspect.holes", { body: "Nut" }, "UnresolvedReference")).toContain("Nut");
    expect(no(ops, "inspect.holes", { within: { min: [0, 0, 1], max: [1, 1, 0] } })).toContain("min");
  });
});

describe("inspect.holes, where a hole starts", () => {
  /** A block with a 45° slope, and a hole through it: down from the slope, or up from the flat bottom. */
  const sloped = (down: boolean, more: Record<string, unknown> = {}) => {
    const ops = fresh();
    run(ops, "solid.box", { corner: [0, 0, 0], length: 50, width: 24, height: 36, name: "Block" });
    const edge = read(ops, "model.select", { kind: "edge", body: "Block", axis: [0, 1, 0], furthest: [1, 0, 1], mode: "one" }).matches[0].ref;
    run(ops, "solid.chamfer", { edges: [edge], distance: 24 });
    const hole = run(ops, "solid.hole", { targets: ["Block"], position: [38, 12, down ? 24 : 0], direction: [0, 0, down ? -1 : 1], diameter: 5, ...more }).feature!;
    return { ops, hole };
  };
  const starts = (ops: DesignOps, center: number[], axis: number[], lean: number, params = {}) =>
    expect(read(ops, "inspect.holes", params).holes, JSON.stringify(read(ops, "inspect.holes", params).holes) + JSON.stringify([center, axis, lean])).toContainEqual(expect.objectContaining({ center: center.map((x) => expect.closeTo(x, 4)), axis: axis.map((x) => expect.closeTo(x, 4)), normal_deviation_deg: lean, off_normal: lean > 0, through: true }));
  const turned = ([x, y, z]: number[], deg: number) => { const s = Math.sin((deg * Math.PI) / 180), c = Math.cos((deg * Math.PI) / 180); return [x! * c + z! * s, y!, z! * c - x! * s]; };

  it("is where the command drilled it from, however the part is turned, copied or cut later", () => {
    for (const [down, more, center, axis, lean] of [[true, {}, [38, 12, 26.5], [0, 0, -1], 45], [true, { depth: 40, type: "drilled", tip_angle: 118 }, [38, 12, 26.5], [0, 0, -1], 45], [false, {}, [38, 12, 0], [0, 0, 1], 0]] as const) {
      const { ops, hole } = sloped(down, more);
      starts(ops, [...center], [...axis], lean);
      for (const angle of [90, 180]) {
        const t = sloped(down, more).ops;
        run(t, "solid.move", { bodies: ["Block"], axis: [0, 1, 0], origin: [0, 0, 0], angle });
        starts(t, turned([...center], angle), turned([...axis], angle), lean);
      }
      run(ops, "solid.mirror", { bodies: ["Block"], plane: { origin: [0, 0, 0], normal: [0, 0, 1] } });
      const copy = ops.getState().bodies.find((b) => b.name !== "Block")!.name;
      starts(ops, [center[0], center[1], -center[2]], [0, 0, -axis[2]], lean, { body: copy });
      expect(read(ops, "inspect.holes", { body: copy }).holes[0].source_feature.id).toBe(hole);
    }
    const { ops, hole } = sloped(false);
    run(ops, "solid.pattern.rectangular", { features: [hole], dir1: [0, 1, 0], count1: 2, spacing1: 7 });
    run(ops, "solid.move", { bodies: ["Block"], axis: [0, 1, 0], origin: [0, 0, 0], angle: 180 });
    for (const y of [12, 19]) starts(ops, [-38, y, 0], [0, 0, -1], 0);
    // The bottom is cut away around it: it starts at what is left.
    const cut = sloped(false).ops;
    run(cut, "solid.box", { corner: [33, -3, 0], length: 10, width: 30, height: 4, operation: "cut", targets: ["Block"] });
    starts(cut, [38, 12, 4], [0, 0, 1], 0);
  });

  it("is the same side in both walls of a tube, and a later counterbore's end", () => {
    for (const [z, way, entries] of [[40, -1, [40, 4]], [0, 1, [0, 36]]] as const) {
      const ops = fresh();
      run(ops, "solid.box", { corner: [0, 0, 0], length: 40, width: 40, height: 40, name: "Tube" });
      run(ops, "solid.box", { corner: [4, -1, 4], length: 32, width: 42, height: 32, operation: "cut", targets: ["Tube"] });
      run(ops, "solid.hole", { targets: ["Tube"], position: [20, 20, z], direction: [0, 0, way], diameter: 5 });
      expect(read(ops, "inspect.holes").holes).toHaveLength(2);
      for (const entry of entries) starts(ops, [20, 20, entry], [0, 0, way], 0);
    }
    const ops = plate();
    drill(ops, { position: [10, 20, 0], direction: [0, 0, 1], diameter: 5 });
    drill(ops, { position: [30, 20, 0], direction: [0, 0, 1], diameter: 5, type: "counterbore", cb_diameter: 9, cb_depth: 2 });
    for (const x of [10, 30]) run(ops, "solid.cylinder", { diameter: 9, height: 3, base: [x, 20, 7], operation: "cut", targets: ["Plate"] });
    expect(holes(ops).holes).toMatchObject([{ center: [10, 20, 10], counterbore: { depth: 3 } }, { center: [30, 20, 0], counterbore: { depth: 2 } }]);
  });

  it("is the sketch's side for holes at sketch points, tapped ones too, and follows a placed component", () => {
    const ops = plate();
    run(ops, "sketch.create", { plane: "XY", name: "Spots" });
    const p = run(ops, "sketch.point", { point: [10, 20] });
    run(ops, "sketch.finish", {});
    run(ops, "solid.hole", { targets: ["Plate"], sketch: "Spots", diameter: 5, ...(p ? {} : {}) });
    drill(ops, { position: [25, 20, 0], direction: [0, 0, 1], thread: "M6" });
    drill(ops, { position: [40, 20, 0], direction: [0, 0, 1], thread: "M6", modeled: true });
    for (const x of [10, 25, 40]) starts(ops, [x, 20, 0], [0, 0, 1], 0);

    const placed = fresh();
    run(placed, "component.create", { name: "Part", grounded: false });
    plate(0, "Plate", placed);
    drill(placed, { position: [10, 20, 0], direction: [0, 0, 1], diameter: 5 });
    run(placed, "component.activate", { component: "root" });
    run(placed, "occurrence.move", { occurrence: "Part:1", axis: [0, 1, 0], angle: 180 });
    starts(placed, [-10, 20, 0], [0, 0, -1], 0);
  });
});

describe("inspect.holes, modelled threads and how far a thread goes", () => {
  it("reads countersunk modelled threads to their seat", () => {
    for (const [thread, major, pitch, angle, through] of [["M4", 4, 0.7, 82, false], ["M8", 8, 1.25, 100, true], ["M10", 10, 1.5, 120, false]] as const) {
      const ops = fresh();
      run(ops, "solid.box", { corner: [0, 0, 0], length: 30, width: 30, height: 20, name: "Plate" });
      drill(ops, { position: [15, 15, 0], direction: [0, 0, 1], thread, modeled: true, type: "countersink", cs_diameter: 2 * major, cs_angle: angle, ...(through ? {} : { depth: 16 }) });
      const depth = through ? 20 : 16, minor = major - (pitch * 5 * Math.sqrt(3)) / 8, seat = (major - minor / 2) / Math.tan((angle * Math.PI) / 360);
      expect(holes(ops).holes).toMatchObject([{ center: [15, 15, 0], axis: [0, 0, 1], through, depth, countersink: { diameter: 2 * major, angle_deg: angle }, thread_depth: expect.closeTo(depth - seat, 4) }]);
    }
  });

  it("keeps apart a countersunk hole and a blind tap on one axis, and a partly threaded side hole follows its part", () => {
    const ops = plate();
    drill(ops, { position: [15, 20, 0], direction: [0, 0, 1], diameter: 4, depth: 4, type: "countersink", cs_diameter: 8, cs_angle: 90 });
    drill(ops, { position: [15, 20, 10], thread: "M4", modeled: true, depth: 4 });
    const [low, tap] = holes(ops).holes;
    expect(low).toMatchObject({ center: [15, 20, 0], countersink: { diameter: 8, angle_deg: 90 }, through: false });
    expect(tap).toMatchObject({ center: [15, 20, 10], depth: 4, through: false });
    expect(tap).not.toHaveProperty("countersink");

    const side = fresh();
    run(side, "solid.box", { corner: [0, 0, 0], length: 16, width: 30, height: 30, name: "Plate" });
    drill(side, { position: [0, 15, 15], direction: [1, 0, 0], thread: "M8", modeled: true, type: "countersink", cs_diameter: 16, cs_angle: 100, depth: 13, thread_depth: 5 });
    const said = { through: false, depth: 13, thread_depth: 5, countersink: { diameter: 16, angle_deg: 100 } };
    expect(holes(side).holes).toMatchObject([{ center: [0, 15, 15], axis: [1, 0, 0], ...said }]);
    run(side, "solid.move", { bodies: ["Plate"], origin: [0, 15, 15], axis: [0, 1, 0], angle: 30 });
    run(side, "solid.move", { bodies: ["Plate"], translate: [20, 5, -10] });
    expect(holes(side).holes).toMatchObject([{ center: [20, 20, 5], axis: [0.866025, 0, -0.5], ...said }]);
  });

  it("reads a countersunk hole in a round rod, modelled or plain", () => {
    for (const modeled of [false, true]) {
      const ops = fresh(), minor = 8 - (1.25 * 5 * Math.sqrt(3)) / 8;
      run(ops, "solid.cylinder", { diameter: 30, height: 40, name: "Plate" });
      drill(ops, { position: [15, 0, 20], direction: [-1, 0, 0], depth: 15, type: "countersink", cs_diameter: 16, cs_angle: 90, ...(modeled ? { thread: "M8", modeled } : { diameter: minor }) });
      const [h] = holes(ops).holes;
      expect(h).toMatchObject({ center: [15, 0, 20], axis: [-1, 0, 0], through: false, depth: 15, countersink: { diameter: 16, angle_deg: 90 }, off_normal: false });
      expect(h).not.toHaveProperty("normal_deviation_deg");
      if (modeled) expect(h.thread_depth).toBeCloseTo(15 - (8 - minor / 2), 4);
    }
  });

  it("tells holes apart by how far they are threaded, and leaves out wall a later cut took", () => {
    const ops = plate();
    drill(ops, { position: [10, 10, 10], thread: "M6", thread_depth: 4 });
    drill(ops, { position: [25, 10, 10], thread: "M6", thread_depth: 7 });
    drill(ops, { position: [40, 10, 0], direction: [0, 0, 1], thread: "M6", thread_depth: 4 });
    drill(ops, { position: [25, 30, 10], thread: "M6", thread_depth: 4, type: "counterbore", cb_diameter: 11, cb_depth: 3 });
    const r = holes(ops);
    expect(r.groups.map((g: any) => [g.thread_depth, g.quantity, !!g.counterbore]).sort()).toEqual([[4, 1, true], [4, 2, false], [7, 1, false]]);

    const cut = plate();
    for (const x of [15, 45]) drill(cut, { position: [x, 20, 10], thread: "M6" });
    for (const [x, z, height] of [[15, 7, 3], [45, 4, 2]]) run(cut, "solid.cylinder", { diameter: 11, height, base: [x, 20, z], operation: "cut", targets: ["Plate"] });
    expect(holes(cut).holes).toMatchObject([{ depth: 10, thread_depth: 7 }, { depth: 10, thread_depth: 8 }]);
  });

  it("gives the hole's own thread, not a longer one on a wider step of its axis", () => {
    const ops = plate();
    drill(ops, { position: [15, 20, 10], thread: "M10", depth: 4 });
    const narrow = drill(ops, { position: [15, 20, 0], direction: [0, 0, 1], thread: "M6", hand: "left", depth: 6, thread_depth: 2 }).feature!;
    expect(holes(ops).holes.find((h: any) => h.source_feature.id === narrow)).toMatchObject({ thread: { hand: "left" } });
  });
});

describe("inspect.hole_stacks", () => {
  const three = (x = 30) => {
    const ops = plate();
    plate(10, "Middle", ops);
    plate(20, "Top", ops);
    for (const [k, t] of ["Plate", "Middle", "Top"].entries()) run(ops, "solid.cylinder", { diameter: 6, height: 10, base: [k === 2 ? x : 30, 20, 10 * k], operation: "cut", targets: [t] });
    return ops;
  };

  it("lines holes up through touching plates, from the top, with the thickness a bolt clamps", () => {
    const r = read(three(), "inspect.hole_stacks");
    expect(r).toEqual({
      stacks: [{ axis: [0, 0, -1], start: [30, 20, 30], end: [30, 20, 0], grip_mm: 30, layers: [{ body: "Top", d_mm: 6, t: [0, 10] }, { body: "Middle", d_mm: 6, t: [10, 20] }, { body: "Plate", d_mm: 6, t: [20, 30] }] }],
      lone: [],
      unchecked: [],
    });
  });

  it("leaves out a hole that is off the line by more than the tolerance, and bodies not asked for", () => {
    const ops = three(30.2);
    expect(read(ops, "inspect.hole_stacks")).toMatchObject({ stacks: [{ grip_mm: 20 }], lone: [{ body: "Top", d_mm: 6, depth_mm: 10 }] });
    expect(read(ops, "inspect.hole_stacks", { axis_tolerance: 0.25 }).stacks).toMatchObject([{ grip_mm: 30 }]);
    expect(read(ops, "inspect.hole_stacks", { bodies: ["Plate", "Top"] })).toMatchObject({ stacks: [], lone: [{ body: "Plate" }, { body: "Top" }] });
    expect(read(ops, "inspect.hole_stacks", { diameters: [[7, 9]] })).toEqual({ stacks: [], lone: [], unchecked: [] });
    expect(no(ops, "inspect.hole_stacks", { diameters: [[9, 7]] })).toContain("min not above max");
    expect(no(ops, "inspect.hole_stacks", { bodies: ["Nut"] }, "UnresolvedReference")).toContain("Nut");
  });

  it("lines a round hole up with a slot, and a slot with a slot", () => {
    const ops = plate();
    plate(10, "Top", ops);
    const slot = (z: number, body: string) => {
      for (const x of [25, 35]) run(ops, "solid.cylinder", { diameter: 6, height: 10, base: [x, 20, z], operation: "cut", targets: [body] });
      run(ops, "solid.box", { corner: [25, 17, z], length: 10, width: 6, height: 10, operation: "cut", targets: [body] });
    };
    slot(10, "Top");
    expect(read(ops, "inspect.hole_stacks")).toMatchObject({ stacks: [], lone: [{ body: "Top", d_mm: 6, depth_mm: 10, slot: { length_mm: 16 } }] });
    expect(read(ops, "inspect.hole_stacks", { slots: false }).lone).toEqual([]);
    run(ops, "solid.cylinder", { diameter: 5, height: 10, base: [33, 20, 0], operation: "cut", targets: ["Plate"] });
    const [s] = read(ops, "inspect.hole_stacks").stacks;
    expect(s).toMatchObject({ start: [33, 20, 20], grip_mm: 20, layers: [{ body: "Top", d_mm: 6, slot: { length_mm: 16 } }, { body: "Plate", d_mm: 5 }] });
    expect(Math.abs(s.layers[0].slot.along[0])).toBe(1);
    slot(0, "Plate");
    expect(read(ops, "inspect.hole_stacks").stacks).toMatchObject([{ grip_mm: 20, layers: [{ slot: {} }, { slot: {} }] }]);
  });

  it("counts a countersunk plate whole, and sees components where they stand", () => {
    const ops = fresh();
    plate(0, "Plate", ops);
    plate(10, "Lid", ops);
    run(ops, "solid.hole", { targets: ["Lid"], position: [30, 20, 20], diameter: 5, type: "countersink", cs_diameter: 10, cs_angle: 90 });
    drill(ops, { position: [30, 20, 0], diameter: 5, direction: [0, 0, 1] });
    expect(read(ops, "inspect.hole_stacks").stacks).toMatchObject([{ start: [30, 20, 20], grip_mm: 20, layers: [{ body: "Lid", t: [0, 10] }, { body: "Plate", t: [10, 20] }] }]);

    const placed = plate();
    run(placed, "solid.cylinder", { diameter: 6, height: 10, base: [30, 20, 0], operation: "cut", targets: ["Plate"] });
    run(placed, "component.create", { name: "Cover" });
    run(placed, "solid.box", { corner: [0, 0, 0], length: 60, width: 40, height: 5, name: "Cover plate" });
    run(placed, "solid.cylinder", { diameter: 6, height: 5, base: [30, 20, 0], operation: "cut", targets: ["Cover plate"] });
    run(placed, "component.activate", { component: "root" });
    run(placed, "occurrence.copy", { occurrence: "Cover:1", translate: [0, 0, 10] });
    const all = read(placed, "inspect.hole_stacks", { bodies: ["Plate", "Cover plate (Cover:2)"] });
    expect(all.stacks).toMatchObject([{ grip_mm: 15, layers: [{ body: "Cover plate (Cover:2)" }, { body: "Plate" }] }]);
  });

  it("does not line two holes up by way of a third that touches neither", () => {
    const ops = plate();
    plate(10, "Top", ops);
    plate(100, "Far", ops);
    for (const [t, x, z] of [["Plate", 30, 0], ["Far", 30.09, 100], ["Top", 30.18, 10]] as const) run(ops, "solid.cylinder", { diameter: 0.15, height: 10, base: [x, 20, z], operation: "cut", targets: [t] });
    const r = read(ops, "inspect.hole_stacks");
    expect(r.stacks).toEqual([]);
    expect(r.lone).toHaveLength(3);
    // With the third between them they are one stack, each lined up with the next.
    const near = plate();
    plate(10, "Middle", near);
    plate(20, "Top", near);
    for (const [t, x, z] of [["Plate", 30, 0], ["Middle", 30.09, 10], ["Top", 30.18, 20]] as const) run(near, "solid.cylinder", { diameter: 6, height: 10, base: [x, 20, z], operation: "cut", targets: [t] });
    expect(read(near, "inspect.hole_stacks").stacks).toMatchObject([{ grip_mm: 30 }]);
  });

  it("lines a slot up only with the holes it lies along, whatever order the plates were made in", () => {
    // Four round holes that each line up with the next, but the first and the last not; the slot fits the last ones alone.
    const made = (order: readonly number[]) => {
      const ops = fresh(), x = [30, 30.09, 30.18, 30.27];
      for (const k of order) {
        plate(10 * k, `P${k}`, ops);
        if (k < 4) run(ops, "solid.cylinder", { diameter: 6, height: 10, base: [x[k]!, 20, 10 * k], operation: "cut", targets: [`P${k}`] });
        else {
          for (const y of [15, 25]) run(ops, "solid.cylinder", { diameter: 6, height: 10, base: [30.27, y, 40], operation: "cut", targets: ["P4"] });
          run(ops, "solid.box", { corner: [27.27, 15, 40], length: 6, width: 10, height: 10, operation: "cut", targets: ["P4"] });
        }
      }
      const r = read(ops, "inspect.hole_stacks");
      return r.stacks.map((s: any) => [s.grip_mm, s.layers.map((l: any) => l.body).sort()]);
    };
    expect(made([0, 1, 2, 3, 4])).toEqual([[50, ["P0", "P1", "P2", "P3", "P4"]]]);
    expect(made([4, 3, 2, 1, 0])).toEqual(made([0, 1, 2, 3, 4]));
  });

  it("leaves a slot alone that lies along no hole it touches", () => {
    const made = (order: readonly string[]) => {
      const ops = fresh();
      // Far lines the other two up, but touches neither; the slot lies along Far's hole alone.
      for (const name of order) {
        const [x, z] = ({ Plate: [30, 0], Top: [30, 10], Far: [30.09, 100] } as Record<string, [number, number]>)[name] ?? [30.18, 20];
        plate(z, name, ops);
        if (name !== "Slot") run(ops, "solid.cylinder", { diameter: 6, height: 10, base: [x, 20, z], operation: "cut", targets: [name] });
        else {
          for (const y of [15, 25]) run(ops, "solid.cylinder", { diameter: 6, height: 10, base: [x, y, z], operation: "cut", targets: [name] });
          run(ops, "solid.box", { corner: [x - 3, 15, z], length: 6, width: 10, height: 10, operation: "cut", targets: [name] });
        }
      }
      const r = read(ops, "inspect.hole_stacks");
      return [r.stacks.map((s: any) => [s.grip_mm, s.layers.map((l: any) => l.body).sort()]), r.lone.map((l: any) => l.body).sort()];
    };
    expect(made(["Plate", "Top", "Slot", "Far"])).toEqual([[[20, ["Plate", "Top"]]], ["Far", "Slot"]]);
    expect(made(["Far", "Slot", "Top", "Plate"])).toEqual([[[20, ["Plate", "Top"]]], ["Far", "Slot"]]);
  });

  it("does not line a slot up with a hole by way of another slot", () => {
    const ops = fresh(), w = 0.15;
    const round = (z: number, name: string, x: number) => { plate(z, name, ops); run(ops, "solid.cylinder", { diameter: w, height: 10, base: [x, 20, z], operation: "cut", targets: [name] }); };
    const slot = (z: number, name: string, a: number[], b: number[]) => {
      plate(z, name, ops);
      for (const [x, y] of [a, b]) run(ops, "solid.cylinder", { diameter: w, height: 10, base: [x, y, z], operation: "cut", targets: [name] });
      const across = a[0] === b[0];
      run(ops, "solid.box", { corner: across ? [a[0]! - w / 2, a[1], z] : [a[0], a[1]! - w / 2, z], length: across ? w : b[0]! - a[0]!, width: across ? b[1]! - a[1]! : w, height: 10, operation: "cut", targets: [name] });
    };
    round(0, "Bottom", 30);
    slot(10, "Middle", [30.18, 15], [30.18, 25]);
    slot(20, "Top", [20.18, 20], [40.18, 20]);
    const without = read(ops, "inspect.hole_stacks");
    round(100, "Far", 30.09);
    expect(read(ops, "inspect.hole_stacks").stacks).toEqual(without.stacks);
    expect(without.stacks).toEqual([]);
  });

  it("names a surface body it cannot check", () => {
    const ops = plate();
    const s = run(ops, "sketch.create", { plane: "XY", name: "S" }).feature!;
    run(ops, "sketch.circle.center", { center: [100, 0], radius: 5 });
    run(ops, "sketch.finish", {});
    run(ops, "surface.extrude", { sketch: s, distance: 10, name: "Tube" });
    for (const id of ["inspect.holes", "inspect.hole_stacks"]) expect(read(ops, id).unchecked).toMatchObject([{ reason: expect.stringMatching(/surface body/) }]);
  });

  it("leaves plates that stand apart alone unless the gap is allowed", () => {
    const ops = plate();
    plate(10.5, "Top", ops);
    for (const [z, t] of [[0, "Plate"], [10.5, "Top"]] as const) run(ops, "solid.cylinder", { diameter: 6, height: 10, base: [30, 20, z], operation: "cut", targets: [t] });
    expect(read(ops, "inspect.hole_stacks").stacks).toEqual([]);
    expect(read(ops, "inspect.hole_stacks", { touching: 0.6 }).stacks).toMatchObject([{ grip_mm: 20.5 }]);
  });
});
