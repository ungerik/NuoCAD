// solid.thread (upstream crates/engine/src/cmd/features.rs thread and crates/doc/src/eval_thread.rs at
// b01cd9515700fedc2f2bc2051b472dc93859d65e): a screw thread on the round wall of a hole or a shaft, called through
// PilotCadOps as an agent would. Oracle values are the volumes upstream's kernel cases record (tests/kernel-cases/threads
// and ladder/06-threads); `tol` is the case's own tolerance.

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import type { ThreadInfo } from "../src/ops/hole.js";
import { fitThread, readThread, type ThreadParams } from "../src/ops/threadcut.js";
import { box, expectClose, kernel, meta, must, refused, solver } from "./support.js";

const measured = (ops: PilotCadOps, body = "Body1") => must(ops.inspect.measure({ body })).bodies[0]!.measures;
const rel = (a: number, b: number) => Math.abs(a - b) / Math.abs(b);
/** A refusal that says why and lands nothing. */
const no = (r: Parameters<typeof refused>[0], why: RegExp) => expect(refused(r, "BadParams").what).toMatch(why);
const thread = (ops: PilotCadOps, params: ThreadParams) => ops.solid.thread(params, meta(ops, "a thread"));

/** A cylinder of radius `r` on z0, or with `on` joined to the bodies there are; its round wall. */
function shaft(ops: PilotCadOps, r: number, h: number, z0 = 0, operation: "new" | "join" = "new") {
  must(ops.sketch.create({ plane: { origin: [0, 0, z0], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "a plane")));
  must(ops.sketch.circleCenter({ center: [0, 0], radius: r }, meta(ops, "a circle")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  const made = must(ops.solid.extrude({ distance: h, operation }, meta(ops, "a cylinder")));
  const role = made.faces!.map((f) => f.role).filter((x) => /side:/.test(x)).at(-1)!;
  return { step: made.feature!, role };
}

/** A hole of `diameter` through a 30 × 30 × 20 block; its wall. */
function bore(ops: PilotCadOps, diameter: number, depth?: number) {
  box(ops, { p1: [30, 30], name: "Body1" });
  const made = must(ops.solid.hole({ position: [15, 15, 20], direction: [0, 0, -1], diameter, ...(depth !== undefined ? { depth } : {}) }, meta(ops, "a hole")));
  return { step: made.feature!, role: made.faces!.map((f) => f.role).find((x) => x.endsWith(":bore"))! };
}

describe("a cosmetic thread", () => {
  it("is recorded on the body and changes nothing of it: the size that fits, or the one named", () => {
    const ops = new PilotCadOps(kernel, solver);
    const face = shaft(ops, 5, 30);
    const before = measured(ops);
    const r = must(thread(ops, { face }));
    expect(r.created_bodies ?? []).toEqual([]);
    expect(measured(ops)).toEqual(before);
    expect(ops.getState().threads).toMatchObject([{ step: r.feature, body: "Body1", designation: "M10", series: "iso_metric_coarse", major_diameter: 10, pitch: 1.5, internal: false, hand: "right", start: 0, end: 30 }]);
    expect(ops.getState().threads![0]).not.toHaveProperty("modeled");
    // A later step names the face by the step that made it, as before.
    must(ops.undo(meta(ops, "no thread")));
    expect(ops.getState().threads ?? []).toEqual([]);
    must(thread(ops, { face, designation: "M10x1-6g-LH", extent: "length", length: "1 cm", from: [0, 0, 30], offset: 2, starts: 2 }));
    const t = ops.getState().threads![0]!;
    expect(t).toMatchObject({ designation: "M10x1-6g-LH", class: "6g", hand: "left", starts: 2, pitch: 1 });
    const z = [t.start, t.end].map((s) => t.axis_point[2] + t.axis[2] * s).sort((a, b) => a - b);
    expectClose(z, [18, 28], 1e-9);
  });

  it("in a hole: the size of the nearest tap drill, or the one it is drawn at", () => {
    for (const [d, size] of [[8.5, "M10"], [5, "M5"], [6.8, "M8"]] as const) {
      const ops = new PilotCadOps(kernel, solver);
      must(thread(ops, { face: bore(ops, d) }));
      expect(ops.getState().threads).toMatchObject([{ designation: size, internal: true, drill_diameter: d }]);
    }
    expect(fitThread("unc", 6.35, false)?.designation).toMatch(/^1\/4-20/);
    expect(readThread("M8x1.25-6H")).toMatchObject({ class: "6H", left: false });
  });

  it("goes when the wall it runs on goes, and is a conflict when its face is gone before it", () => {
    const ops = new PilotCadOps(kernel, solver);
    const other = shaft(ops, 5, 12, 40);
    const face = shaft(ops, 5, 30);
    const t = must(thread(ops, { face, designation: "M10" })).feature!;
    must(ops.amend(t, { designation: "M10x1.25" }, meta(ops, "a fine one")));
    expect(ops.getState().threads).toMatchObject([{ pitch: 1.25 }]);
    no(ops.amend(t, { designation: "M20" }, meta(ops, "too large")), /M20 thread does not fit a 10 mm shaft; this shaft takes M10/);
    must(ops.retract(face.step, meta(ops, "no shaft")));
    expect(ops.getState().conflicts).toHaveLength(1);
    expect(ops.getState().threads ?? []).toEqual([]);
    must(ops.resolve(ops.getState().conflicts[0]!.conflictKey, { rebind: other }, meta(ops, "on the new shaft")));
    expect(ops.getState().conflicts).toHaveLength(0);
    expect(ops.getState().threads).toMatchObject([{ step: t, pitch: 1.25, end: 12 }]);
  });
});

describe("a modelled thread", () => {
  it("runs off both free ends of a bolt: upstream's volume, either hand, the wall keeping its name", () => {
    for (const hand of ["right", "left"] as const) {
      const ops = new PilotCadOps(kernel, solver);
      const face = shaft(ops, 5, 30);
      const r = must(thread(ops, { face, designation: "M10", modeled: true, hand }));
      expect(rel(measured(ops).volume_mm3!, 1954.24591725)).toBeLessThan(1e-4);
      expect(ops.getState().threads).toMatchObject([{ modeled: true, hand, drill_diameter: 10 }]);
      expect(r.faces!.some((f) => f.role === `${face.step}:${face.role}`)).toBe(true);
      expect(r.faces!.some((f) => f.role === `${face.step}:${r.feature}:root`)).toBe(true);
      // The end faces are the shaft's own still, for a step after it.
      must(ops.solid.hole({ position: [0, 0, 30], direction: [0, 0, -1], diameter: 3, depth: 5 }, meta(ops, "a hole in the end")));
    }
  });

  it("over a length from one end", () => {
    const ops = new PilotCadOps(kernel, solver);
    const face = shaft(ops, 5, 30);
    no(thread(ops, { face, modeled: true, length: 15 }), /both ends of the face are free: say which end the thread starts from/);
    must(thread(ops, { face, modeled: true, length: 15, from: { x: 0, y: 0, z: 30 } }));
    const m = measured(ops);
    expect(rel(m.volume_mm3!, 2155.220203721)).toBeLessThan(1e-3);
    expectClose([m.center_of_mass![2]], [14.300624991390395], 1e-2);
  });

  it("down to the plane of a shoulder", () => {
    const ops = new PilotCadOps(kernel, solver);
    shaft(ops, 8, 10);
    const face = shaft(ops, 5, 25, 10, "join");
    must(thread(ops, { face, designation: "M10", modeled: true }));
    const m = measured(ops);
    expect(rel(m.volume_mm3!, 3639.157562673)).toBeLessThan(1e-3);
    expectClose([m.center_of_mass![2]], [12.831323], 1e-2);
  });

  it("in a hole, bored out to the thread's minor diameter first", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(thread(ops, { face: bore(ops, 8.5), designation: "M10", modeled: true }));
    expect(rel(measured(ops).volume_mm3!, 16697.169412703)).toBeLessThan(5e-3);
    expect(ops.getState().threads![0]!.drill_diameter).toBeCloseTo(8.376, 3);
  });

  it("in a blind hole, clear of its flat bottom, or cut down to it with to_bottom", () => {
    // By ISO 68-1 for M10 × 1.5: the groove runs from the minor radius, 3P/4 wide, out to the major one, P/8 wide, and
    // takes its section times the way of its centroid a turn (Pappus).
    const P = 1.5, minor = 10 - 1.25 * Math.cos(Math.PI / 6) * P, depth = 5 - minor / 2, wide = (3 * P) / 4, root = P / 8;
    const turn = 2 * Math.PI * (minor / 2 + (depth * (wide + 2 * root)) / (3 * (wide + root))) * ((wide + root) / 2) * depth;
    const cut = (more: Partial<ThreadParams>) => {
      const ops = new PilotCadOps(kernel, solver);
      const face = bore(ops, minor, 4 * P);
      const before = measured(ops).volume_mm3!;
      must(thread(ops, { face, designation: "M10", modeled: true, ...more }));
      expectClose(measured(ops).bbox.min, [0, 0, 0], 1e-6);
      return before - measured(ops).volume_mm3!;
    };
    expect(cut({ to_bottom: true })).toBeCloseTo(4 * turn, 2);
    // Without it the groove's middle starts half the tool's width above the bottom; the tool reaches P/10 into the hole.
    const clear = wide / 2 + (P / 10) * Math.tan(Math.PI / 6);
    expect(cut({})).toBeCloseTo((4 - clear / P) * turn, 2);
  });

  it("a pipe thread, by its own flanks", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(thread(ops, { face: shaft(ops, 10.4775, 10.885714285714286), designation: "G 1/2", modeled: true }));
    expect(rel(measured(ops).volume_mm3!, 3355.923237102)).toBeLessThan(5e-3);
  });

  it("of two starts takes as much as one start of the same pitch", () => {
    const volume = (starts: number) => {
      const ops = new PilotCadOps(kernel, solver);
      must(thread(ops, { face: shaft(ops, 5, 12), modeled: true, starts }));
      return measured(ops).volume_mm3!;
    };
    expect(rel(volume(2), volume(1))).toBeLessThan(1e-3);
  });
});

describe("where a modelled thread runs", () => {
  it("asks for the end when `from` lies halfway or both ends are shoulders, and needs room between shoulders", () => {
    const ops = new PilotCadOps(kernel, solver);
    const face = shaft(ops, 4, 20);
    no(thread(ops, { face, modeled: true, length: 5, from: [4, 0, 10] }), /as near one end of the face as the other/);

    // A neck between two collars.
    const between = (h: number) => {
      const neck = new PilotCadOps(kernel, solver);
      shaft(neck, 8, 5, -5);
      const wall = shaft(neck, 4, h, 0, "join");
      shaft(neck, 8, 5, h, "join");
      return { neck, wall };
    };
    const { neck, wall } = between(20);
    no(thread(neck, { face: wall, modeled: true, length: 5 }), /material goes on past both ends of the face: say which end/);
    const short = between(1);
    no(thread(short.neck, { face: short.wall, modeled: true }), /too short to model between the shoulders/);
  });
});

describe("a wall that is not the thread's size", () => {
  // Upstream's kernel cases 2369 and 2705, by ISO 68-1 and Pappus: M8 takes 8.32555 mm³ a turn from its hole at the minor
  // diameter 6.646835 mm, M14 50.18900 from its shaft.
  it("is opened to the minor diameter in a hole and turned down to the major one on a shaft", () => {
    const nut = new PilotCadOps(kernel, solver);
    shaft(nut, 8, 5);
    const hole = must(nut.solid.hole({ position: [0, 0, 5], direction: [0, 0, -1], diameter: 6.3 }, meta(nut, "a drill")));
    must(thread(nut, { face: { step: hole.feature!, role: hole.faces!.find((f) => f.role.endsWith(":bore"))!.role }, designation: "M8", modeled: true }));
    expect(rel(measured(nut).volume_mm3!, 798.5114)).toBeLessThan(1e-4);

    const boss = new PilotCadOps(kernel, solver);
    box(boss, { p0: [-10, -10], p1: [10, 10], distance: 4, name: "Body1" });
    must(thread(boss, { face: shaft(boss, 7.3, 15, 4, "join"), designation: "M14", length: 10, modeled: true }));
    expect(rel(measured(boss).volume_mm3!, 3658.1256)).toBeLessThan(1e-4);
  });

  it("is filled up to it, but not where something opens in the wall", () => {
    const build = (cross: boolean) => {
      const ops = new PilotCadOps(kernel, solver);
      const face = shaft(ops, 4.9, 12);
      if (cross) must(ops.solid.hole({ position: [4.9, 0, 6], direction: [-1, 0, 0], diameter: 2 }, meta(ops, "a cross hole")));
      return { ops, r: thread(ops, { face, designation: "M10", modeled: true }) };
    };
    const { ops, r } = build(false);
    must(r);
    // Upstream's M10 on a 10 × 12 mm rod.
    expect(rel(measured(ops).volume_mm3!, 781.6984)).toBeLessThan(1e-3);
    no(build(true).r, /can't be filled to 10 mm, the M10 thread's major diameter: its wall is open/);
  });
});

describe("solid.hole with modeled: true", () => {
  it("drills at the minor diameter and cuts the thread of every point in one step", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, { p1: [40, 20], distance: 10, name: "Body1" });
    must(ops.sketch.create({ plane: { origin: [0, 0, 10], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "the top")));
    for (const x of [10, 30]) must(ops.sketch.point({ point: [x, 10] }, meta(ops, "a point")));
    const sketch = must(ops.sketch.finish({}, meta(ops, "done")));
    expect(sketch).toBeTruthy();
    const r = must(ops.solid.hole({ sketch: ops.getState().steps.filter((s) => s.command === "sketch.create").at(-1)!.stepId, thread: "M8", modeled: true }, meta(ops, "two tapped holes")));
    const want = 8000 - 2 * Math.PI * (6.646835 / 2) ** 2 * 10 - 16 * 8.32555;
    expect(rel(measured(ops).volume_mm3!, want)).toBeLessThan(1e-4);
    expect(r.threads).toHaveLength(2);
    expect(r.threads![0]).toMatchObject({ designation: "M8", modeled: true, internal: true, start: 0, end: 10 });
    expect(r.threads![0]!.drill_diameter).toBeCloseTo(6.646835, 5);
    expect(r.faces!.filter((f) => /:point:[^:]+:thread:root$/.test(f.role))).toHaveLength(2);
  });

  it("threads down to thread_depth in a blind hole with a drill tip, and an amend makes it cosmetic", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, { p1: [20, 20], distance: 20, name: "Body1" });
    const p = { position: [10, 10, 20] as [number, number, number], direction: [0, 0, -1] as [number, number, number], thread: "M8", depth: 15, tip_angle: 118 };
    const step = must(ops.solid.hole({ ...p, thread_depth: 10, modeled: true }, meta(ops, "a tapped hole"))).feature!;
    // Eight turns, the last one stopping square in the wall.
    const r = 6.646835 / 2, drilled = Math.PI * r ** 2 * (15 + r / Math.tan((59 * Math.PI) / 180) / 3);
    expect(rel(measured(ops).volume_mm3!, 8000 - drilled - 8 * 8.32555)).toBeLessThan(1e-4);
    must(ops.amend(step, { modeled: false }, meta(ops, "cosmetic")));
    expect(ops.getState().threads).toMatchObject([{ drill_diameter: 6.8, end: 10 }]);
    expect(ops.getState().threads![0]).not.toHaveProperty("modeled");
    // The full depth: the groove stops clear of the bottom, by half its width.
    must(ops.amend(step, { modeled: true, thread_depth: null }, meta(ops, "all of it")));
    expect(ops.getState().threads).toMatchObject([{ modeled: true, start: 0, end: 15 }]);
  });
});

describe("a tapped hole of a depth", () => {
  it("keeps its thread to that depth where it runs into an older bore of the same diameter", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, { p1: [20, 20], distance: 20, name: "Body1" });
    // ISO 68-1: the diameter it is drilled at, 5/4 of the thread's triangle (√3/2 of the 1.25 mm pitch) less than 8 mm.
    const minor = 8 - 1.25 * 1.25 * (Math.sqrt(3) / 2);
    must(ops.solid.hole({ position: [10, 10, 0], direction: [0, 0, 1], diameter: minor, depth: 12 }, meta(ops, "a bore from below")));
    const r = must(ops.solid.hole({ position: [10, 10, 20], direction: [0, 0, -1], thread: "M8", depth: 10, modeled: true }, meta(ops, "tapped from above")));
    expect(r.threads).toMatchObject([{ modeled: true, start: 0, end: 10 }]);
    expect(rel(measured(ops).volume_mm3!, 8000 - Math.PI * (minor / 2) ** 2 * 20 - 8 * 8.32555)).toBeLessThan(1e-4);
  });

  it("cuts it where it is recorded when it starts in an older bore of its diameter", () => {
    const minor = 8 - 1.25 * 1.25 * (Math.sqrt(3) / 2);
    // From the older bore's floor on, and from a point inside it.
    for (const p of [{ position: [10, 10, 14], depth: 12 }, { position: [10, 10, 16], from_position: true, depth: 10 }] as const) {
      const build = (thread: object) => {
        const ops = new PilotCadOps(kernel, solver);
        box(ops, { p1: [20, 20], distance: 20, name: "Body1" });
        must(ops.solid.hole({ position: [10, 10, 20], direction: [0, 0, -1], diameter: minor, depth: 6 }, meta(ops, "a bore")));
        const r = must(ops.solid.hole({ ...p, position: [...p.position], direction: [0, 0, -1], ...thread }, meta(ops, "a hole on from it")));
        return { threads: r.threads, volume: measured(ops).volume_mm3!, z: measured(ops).center_of_mass![2] };
      };
      const tapped = build({ thread: "M8", modeled: true }), plain = build({ diameter: minor });
      const [t] = tapped.threads!, [from, to] = [t!.start, t!.end].map((x) => t!.axis_point[2] + x * t!.axis[2]);
      expect([from, to]).toEqual([p.position[2], p.position[2] - p.depth]);
      // The height of what the groove takes away: the middle of the threaded length, a little up as it stops clear of the bottom.
      const middle = (plain.volume * plain.z - tapped.volume * tapped.z) / (plain.volume - tapped.volume) - (from! + to!) / 2;
      expect(middle).toBeGreaterThan(0);
      expect(middle).toBeLessThan(0.7);
    }
  });

  it("starts where the bore opens in a slanted face, and keeps its depth", () => {
    // How many turns' worth of groove a hole 12 mm deep takes from a block whose top rises by `slope` along x: above the
    // point on the axis the bore's wall goes on up one side.
    const turns = (slope: number) => {
      const volume = (modeled: boolean) => {
        const ops = new PilotCadOps(kernel, solver);
        must(ops.sketch.create({ plane: { origin: [0, 0, 0], x_dir: [1, 0, 0], y_dir: [0, 0, 1] } }, meta(ops, "a side view")));
        must(ops.sketch.line({ points: [[-15, 0], [15, 0], [15, 20 + 15 * slope], [-15, 20 - 15 * slope]], closed: true }, meta(ops, "the outline")));
        must(ops.sketch.finish({}, meta(ops, "done")));
        must(ops.solid.extrude({ distance: 15, distance2: 15, name: "Body1" }, meta(ops, "a wedge")));
        const minor = 8 - 1.25 * 1.25 * (Math.sqrt(3) / 2);
        must(ops.solid.hole({ position: [0, 0, 20], direction: [0, 0, -1], depth: 12, ...(modeled ? { thread: "M8", modeled } : { diameter: minor }) }, meta(ops, "a hole")));
        return measured(ops).volume_mm3!;
      };
      return (volume(false) - volume(true)) / 8.32555;
    };
    const flat = turns(0);
    expect(flat).toBeCloseTo(9.17, 1);
    for (const slope of [0.3, 0.6]) expect(Math.abs(turns(slope) - flat)).toBeLessThan(0.15);
  });
});

describe("a thread whose lost face was answered by another", () => {
  it("is copied on that one by Paste New, and asks nothing again", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.component.create({ name: "Part" }, meta(ops, "a part")));
    const other = shaft(ops, 5, 12, 40);
    const face = shaft(ops, 5, 30);
    must(thread(ops, { face, modeled: true, designation: "M10" }));
    must(ops.retract(face.step, meta(ops, "no shaft")));
    must(ops.resolve(ops.getState().conflicts[0]!.conflictKey, { rebind: other }, meta(ops, "on the other shaft")));
    const v = ops.getState().bodies.map((b) => b.measures.volume_mm3!);
    must(ops.component.pasteNew({ component: "Part", translate: [50, 0, 0] }, meta(ops, "a second part")));
    expect(ops.getState().conflicts).toEqual([]);
    expect(ops.getState().threads).toMatchObject([{ designation: "M10", modeled: true }, { designation: "M10", modeled: true }]);
    expectClose(ops.getState().bodies.map((b) => b.measures.volume_mm3!), [...v, ...v], 1e-6);
  });
});

describe("a modelled thread beside what else the body has", () => {
  it("and a coil's groove leave a part with a spline outline its volume and its centre of mass", () => {
    // OCCT integrates helical walls adaptively and is off by up to 13 % that way over an extruded spline.
    const plate = () => {
      const ops = new PilotCadOps(kernel, solver);
      must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
      must(ops.sketch.splineFitPoint({ points: [[-30, 0], [0, 20], [30, 0], [0, -24]], periodic: true }, meta(ops, "a closed spline")));
      must(ops.sketch.finish({}, meta(ops, "done")));
      must(ops.solid.extrude({ distance: 10, name: "Body1" }, meta(ops, "a plate")));
      return ops;
    };
    const ops = plate(), before = measured(ops), hole = Math.PI * (6.646835 / 2) ** 2 * 10 + 8 * 8.32555;
    must(ops.solid.hole({ position: [0, 0, 10], direction: [0, 0, -1], thread: "M8", modeled: true }, meta(ops, "a tapped hole")));
    const after = measured(ops), left = before.volume_mm3! - hole;
    expect(rel(after.volume_mm3!, left)).toBeLessThan(1e-5);
    // The hole's own centre lies on its axis but for the groove's ends.
    expect(after.center_of_mass![1]).toBeCloseTo((before.center_of_mass![1] * before.volume_mm3!) / left, 4);

    // A coil's groove about the plate's own axis takes what it takes from a plain block.
    const groove = { base: [0, 0, 2], diameter: 12, section_size: 2, revolutions: 2, pitch: 3, operation: "cut" } as const;
    const cut = plate(), block = new PilotCadOps(kernel, solver);
    box(block, { p0: [-20, -20], p1: [20, 20], distance: 10, name: "Body1" });
    must(cut.solid.coil(groove, meta(cut, "a groove"))), must(block.solid.coil(groove, meta(block, "a groove")));
    expect(before.volume_mm3! - measured(cut).volume_mm3!).toBeCloseTo(16000 - measured(block).volume_mm3!, 1);
  });

  it("cuts on past a countersink or a chamfer at its free end", () => {
    // The groove runs a pitch past the wall and takes some of the cone there, more than the wall alone gives it.
    const sunk = (more: object) => {
      const ops = new PilotCadOps(kernel, solver);
      box(ops, { p1: [30, 30], name: "Body1" });
      must(ops.solid.hole({ position: [15, 15, 20], direction: [0, 0, -1], thread: "M8", type: "countersink", cs_diameter: 14, cs_angle: 90, ...more } as never, meta(ops, "a countersunk hole")));
      return measured(ops).volume_mm3!;
    };
    // The groove takes 110.496 mm³, where the wall below the cone alone would give it 108.721; the hole itself is drilled
    // at 6.647 mm in place of the 6.8 mm tap drill, 26.466 mm³ less.
    expect(sunk({}) - sunk({ modeled: true })).toBeCloseTo(84.03, 2);

    const ops = new PilotCadOps(kernel, solver);
    const sketch = must(ops.sketch.create({ plane: "XZ" }, meta(ops, "a half section"))).feature!;
    const pts: [number, number][] = [[0, 0], [4, 0], [5, 1], [5, 19], [4, 20], [0, 20]];
    pts.forEach((p, i) => must(ops.execute("sketch.line", { points: [p, pts[(i + 1) % pts.length]!] }, meta(ops, "a side"))));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const rod = must(ops.solid.revolve({ sketch, axis: "Z", name: "Body1" }, meta(ops, "a chamfered rod")));
    const before = measured(ops).volume_mm3!;
    must(thread(ops, { face: { step: rod.feature!, role: "side:l3" }, designation: "M10", modeled: true }));
    expect(before - measured(ops).volume_mm3!).toBeCloseTo(249.750355, 3);
  });

  it("sets the wall's size on a body that stands in two pieces", () => {
    const ops = new PilotCadOps(kernel, solver);
    const face = shaft(ops, 4.9, 20);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a plane")));
    must(ops.sketch.circleCenter({ center: [40, 0], radius: 3 }, meta(ops, "a circle")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 10, operation: "join" }, meta(ops, "a piece of its own")));
    const apart = Math.PI * 9 * 10;
    must(thread(ops, { face, designation: "M10", modeled: true }));
    const one = new PilotCadOps(kernel, solver);
    must(thread(one, { face: shaft(one, 4.9, 20), designation: "M10", modeled: true }));
    expect(rel(measured(ops).volume_mm3! - apart, measured(one).volume_mm3!)).toBeLessThan(1e-6);
  });
});

describe("a thread on a body that moves", () => {
  const move = (ops: PilotCadOps, params: Record<string, unknown>) => must(ops.solid.move({ bodies: ["Body1"], ...params } as never, meta(ops, "a move")));
  const spanX = (t: ThreadInfo) => [t.start, t.end].map((x) => t.axis_point[0] + x * t.axis[0]).sort((x, y) => x - y);

  it("runs on the wall where the move carried it, from the end `from` is near there", () => {
    const straight = new PilotCadOps(kernel, solver);
    must(thread(straight, { face: shaft(straight, 5, 30), modeled: true, length: 10, from: [0, 0, 30] }));
    const ops = new PilotCadOps(kernel, solver);
    const face = shaft(ops, 5, 30);
    // Laid down along X: its foot at x = 100, its top at x = 130.
    move(ops, { axis: [0, 1, 0], angle: 90, translate: [100, 0, 0] });
    must(thread(ops, { face, modeled: true, length: 10, from: [130, 0, 0] }));
    expect(measured(ops).bbox!.min[0]).toBeCloseTo(100, 6);
    expect(rel(measured(ops).volume_mm3!, measured(straight).volume_mm3!)).toBeLessThan(1e-7);
    expectClose(spanX(ops.getState().threads![0]!), [120, 130], 1e-9);
  });

  it("goes along with a move, and turns its hand in a mirror image, cut or cosmetic", () => {
    for (const modeled of [true, false]) {
      const ops = new PilotCadOps(kernel, solver);
      const t = must(thread(ops, { face: shaft(ops, 5, 30), modeled, starts: 2, length: 10, from: [0, 0, 30] })).feature!;
      const { volume_mm3: v, area_mm2: a } = measured(ops);
      move(ops, { axis: [0, 1, 0], angle: 90, translate: [100, 0, 0] });
      const image = must(ops.solid.mirror({ bodies: ["Body1"], plane: "YZ" } as never, meta(ops, "its image")));
      const name = image.created_bodies![0]!;
      for (const body of ["Body1", name]) {
        expect(rel(measured(ops, body).volume_mm3!, v!)).toBeLessThan(1e-7);
        expect(rel(measured(ops, body).area_mm2!, a!)).toBeLessThan(1e-7);
      }
      const threads = () => Object.fromEntries(ops.getState().threads!.map((x) => [x.body, { hand: x.hand, starts: x.starts, modeled: x.modeled, x: spanX(x).map((y) => Math.round(1e6 * y) / 1e6) }]));
      expect(threads()).toEqual({ Body1: { hand: "right", starts: 2, modeled: modeled || undefined, x: [120, 130] }, [name]: { hand: "left", starts: 2, modeled: modeled || undefined, x: [-130, -120] } });
      // The thread's own step still runs before the move: an amend changes the body where it is now, and its image.
      must(ops.amend(t, { length: 5 }, meta(ops, "a shorter thread")));
      expect(threads()).toMatchObject({ Body1: { x: [125, 130] }, [name]: { x: [-130, -125] } });
    }
  });

  it("joined to its own mirror image, both keep their threads", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(thread(ops, { face: shaft(ops, 5, 30), modeled: true, length: 10, from: [0, 0, 30] }));
    const one = measured(ops).volume_mm3!;
    must(ops.solid.mirror({ bodies: ["Body1"], plane: "XY", combine: true } as never, meta(ops, "a double-ended stud")));
    expect(rel(measured(ops).volume_mm3!, 2 * one)).toBeLessThan(1e-6);
    expect(ops.getState().threads!.map((t) => [t.body, t.hand])).toEqual([["Body1", "right"], ["Body1", "left"]]);
  });
});

describe("solid.thread refuses", () => {
  it("what is no round wall, does not fit it or would cut through it, and lands nothing", () => {
    const ops = new PilotCadOps(kernel, solver);
    const face = shaft(ops, 4, 20);
    no(thread(ops, { face: { step: face.step, role: "top" } }), /needs the round wall of a hole or shaft; for a threaded hole in this face, use Hole/);
    no(thread(ops, { face, designation: "M6" }), /an M6 thread does not fit a 8 mm shaft; this shaft takes M8/);
    no(thread(ops, { face, designation: "Rp 1/8" }), /hole's thread; a shaft takes/);
    no(thread(ops, { face, designation: "M8", modeled: true, class: "6g" }), /no class on a modelled thread/);
    no(thread(ops, { face, designation: "M8", class: "6H" }), /for a hole/);
    no(thread(ops, { face, designation: "M8x9" }), /M8x9/);
    no(thread(ops, { face, extent: "length" }), /extent length needs it/);
    no(thread(ops, { face, offset: 25, from: [0, 0, 0] }), /leaves nothing to thread/);
    no(thread(ops, { face, to_bottom: true }), /only a modelled one/);
    no(thread(ops, { face, ease_out: "1 mm" } as never), /a runout is not ported yet/);
    no(thread(ops, { face, tip: "chamfer" } as never), /a chamfered tip is not ported yet/);
    no(thread(ops, { face, starts: 9 }), /from 1 to 8/);
    expect(ops.getState().threads ?? []).toEqual([]);

    const pipe = new PilotCadOps(kernel, solver);
    const outer = shaft(pipe, 5, 20);
    must(pipe.solid.hole({ position: [0, 0, 20], direction: [0, 0, -1], diameter: 8.4 }, meta(pipe, "a bore")));
    no(thread(pipe, { face: outer, designation: "M10", modeled: true }), /would cut through the wall: make the bore less than 8.376 mm across/);

    // From the inside too: the groove of an M10 in a bore reaches its major diameter, past a 9.8 mm sleeve's outside.
    const sleeve = new PilotCadOps(kernel, solver);
    shaft(sleeve, 4.9, 10);
    const bored = must(sleeve.solid.hole({ position: [0, 0, 10], direction: [0, 0, -1], diameter: 8.5 }, meta(sleeve, "a bore")));
    const inner = { step: bored.feature!, role: bored.faces!.map((f) => f.role).find((x) => x.endsWith(":bore"))! };
    no(thread(sleeve, { face: inner, designation: "M10", modeled: true }), /would cut through the wall: make the body more than 10 mm across/);
    must(thread(sleeve, { face: inner, designation: "M10" }));
  });

  it("a class no shaft has, and a designation another field contradicts", () => {
    const ops = new PilotCadOps(kernel, solver);
    const face = shaft(ops, 4, 20);
    // ISO 965-1: the pitch diameter's grade and the crest's, in one tolerance position; one alone when they are equal.
    must(thread(ops, { face, designation: "M8", class: "5g6g" }));
    expect(ops.getState().threads).toMatchObject([{ designation: "M8-5g6g", class: "5g6g" }]);
    must(ops.undo(meta(ops, "no thread")));
    no(thread(ops, { face, designation: "M8", class: "6g6g" }), /ISO metric shaft's class/);
    no(thread(ops, { face, designation: "M8-6g", class: "4h" }), /writes class 6g/);
    no(thread(ops, { face, designation: "M8-LH", hand: "right" }), /is a left-hand thread/);
    no(thread(ops, { face, designation: "M8", series: "UNC" }), /not UNC/);
    no(thread(ops, { face, class: "6g" }), /absent without designation/);
    no(thread(ops, { face, extent: "full", length: 3 }), /absent with extent full/);
    no(thread(ops, { face, designation: "R 1/8" }), /a taper thread, which is not ported yet; `G 1\/8` is the parallel one/);
    expect(ops.getState().threads ?? []).toEqual([]);

    // ASME B1.1: A is a shaft's class, B a hole's. A quarter inch is 6.35 mm.
    const inch = new PilotCadOps(kernel, solver);
    const quarter = shaft(inch, 3.175, 20);
    no(thread(inch, { face: quarter, designation: "1/4-20 UNC", class: "2B" }), /1A, 2A or 3A \(ASME B1.1\).*2B is for a hole/);
    must(thread(inch, { face: quarter, designation: "1/4-20 UNC-2A" }));
    expect(inch.getState().threads).toMatchObject([{ designation: "1/4-20 UNC-2A", class: "2A", series: "unc", major_diameter: 6.35, pitch: 1.27 }]);

    const pin = new PilotCadOps(kernel, solver);
    no(thread(pin, { face: shaft(pin, 0.2, 5) }), /no ISO metric coarse thread fits a 0.4 mm shaft/);
  });

  it("more turns than a boolean can cut in time", () => {
    const ops = new PilotCadOps(kernel, solver);
    no(thread(ops, { face: shaft(ops, 5, 200), modeled: true }), /limited to 100 turns \(150 mm at this pitch\)/);
  });

  it("fewer turns the more starts it has, since the boolean's time goes with both", () => {
    const ops = new PilotCadOps(kernel, solver);
    const face = shaft(ops, 5, 60);
    no(thread(ops, { face, starts: 4, modeled: true }), /of 4 starts is limited to 25 turns \(37\.5 mm at this pitch\); make it shorter, with fewer starts, or use a cosmetic one/);
    must(thread(ops, { face, starts: 4, modeled: true, length: 9, from: [0, 0, 60] }));
  });

  it("a face it cannot take, pointing at `face` itself, in the call and in an amend", () => {
    const ops = new PilotCadOps(kernel, solver);
    const face = shaft(ops, 5, 30);
    const step = must(thread(ops, { face })).feature!;
    const later = shaft(ops, 5, 30, 50);
    expect(refused(ops.amend(step, { face: later }, meta(ops, "a shaft made after it")), "BadParams")).toMatchObject({ context: { pointer: "/face" } });
    must(ops.component.create({ name: "Part" }, meta(ops, "a part")));
    expect(refused(thread(ops, { face }), "BadParams")).toMatchObject({ context: { pointer: "/face" } });
  });

  it("more turns than that over all the points and bodies of a hole", () => {
    // M2 is 0.4 mm a turn: 2 × 10 turns through the lower plate, then 2 × 95 through the block on it.
    const ops = new PilotCadOps(kernel, solver);
    box(ops, { p1: [20, 10], distance: 4, name: "Plate" });
    must(ops.sketch.create({ plane: { origin: [0, 0, 4], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "the top")));
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [20, 10] }, meta(ops, "the outline")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 38, name: "Block" }, meta(ops, "a block")));
    must(ops.sketch.create({ plane: { origin: [0, 0, 42], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }, meta(ops, "its top")));
    for (const x of [5, 15]) must(ops.sketch.point({ point: [x, 5] }, meta(ops, "a point")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const sketch = ops.getState().steps.filter((s) => s.command === "sketch.create").at(-1)!.stepId;
    const r = ops.solid.hole({ sketch, thread: "M2", modeled: true }, meta(ops, "too many turns"));
    expect(r.ok ? "" : JSON.stringify(r.error)).toMatch(/limited to 200 turns together, and these have 21\d or more/);
  });

  it("several starts of a pipe thread, by its name or by the size that fits", () => {
    const ops = new PilotCadOps(kernel, solver);
    const face = shaft(ops, 20.955 / 2, 20);
    no(thread(ops, { face, designation: "G 1/2", starts: 2 }), /a pipe thread has one start/);
    no(thread(ops, { face, series: "bspp_g", starts: 2 }), /a pipe thread has one start/);
    must(thread(ops, { face, series: "bspp_g" }));
  });
});

describe("where a modelled thread's groove starts (upstream #29831)", () => {
  type Turn = readonly [axis: readonly [number, number, number], angle: number];
  const run = (ops: PilotCadOps, id: string, params: Record<string, unknown>) => must(ops.execute(id, params, meta(ops, id)));
  /** An M10 rod 3.5 long (no whole number of turns) from the origin along `axis`, as a Cylinder or as a sketch circle extruded along Z; its round wall. */
  const rod = (ops: PilotCadOps, made: "cylinder" | "circle" | "revolved", axis: readonly number[] = [0, 0, 1]) => {
    if (made === "cylinder") return { step: run(ops, "solid.cylinder", { radius: 5, height: 3.5, axis, name: "Body1" }).feature, role: "side" };
    if (made === "circle") return shaft(ops, 5, 3.5);
    must(ops.sketch.create({ plane: "XZ" }, meta(ops, "a half section")));
    run(ops, "sketch.rectangle.two_point", { p0: [0, 0], p1: [5, 3.5] });
    must(ops.sketch.finish({}, meta(ops, "done")));
    const r = run(ops, "solid.revolve", { axis: "Z", name: "Body1" });
    return { step: r.feature, role: ops.getState().steps.find((s) => s.stepId === r.feature)!.topology!.faces.find((x) => x.role.startsWith("side:") && Math.abs(Math.hypot(x.center[0], x.center[1]) - 5) < 5 && Math.abs(x.normal[2]) < 1e-6)!.role };
  };
  /** The rod threaded, turned before the thread or after it; its volume and its centre of mass, which the groove moves off
   *  the axis. */
  const threaded = (made: Parameters<typeof rod>[1], turn?: { by: Turn; first: boolean }, extra: Partial<ThreadParams> = {}, axis?: readonly number[]) => {
    const ops = new PilotCadOps(kernel, solver);
    const face = rod(ops, made, axis);
    const turned = () => run(ops, "solid.move", { bodies: ["Body1"], axis: turn!.by[0], angle: turn!.by[1] }).feature;
    if (turn?.first) turned();
    const step = must(thread(ops, { face, designation: "M10", modeled: true, ...extra })).feature!;
    if (turn && !turn.first) turned();
    const m = measured(ops);
    return { ops, step, volume: m.volume_mm3!, centre: m.center_of_mass! };
  };
  const same = (a: ReturnType<typeof threaded>, b: ReturnType<typeof threaded>) => {
    expect(rel(a.volume, b.volume)).toBeLessThan(1e-7);
    expectClose(a.centre, b.centre, 1e-6);
  };
  const decided = (t: ReturnType<typeof threaded>) => t.ops.entries().map((e) => e.entry).filter((e) => (e.kind === "op" || e.kind === "amend") && e.stepId === t.step).at(-1) as { decided?: Record<string, unknown> };

  for (const made of ["cylinder", "circle"] as const)
    it(`turns with the part, on ${made === "cylinder" ? "a Cylinder" : "an extruded circle"}: threaded and then turned, or turned and then threaded`, () => {
      for (const by of [[[0, 0, 1], 90], [[1, 0, 0], 180], [[0, 0, 1], 30]] as Turn[]) {
        const after = threaded(made, { by, first: false }), before = threaded(made, { by, first: true });
        expect(Math.hypot(after.centre[0], after.centre[1])).toBeGreaterThan(1e-3);
        same(before, after);
        expect(decided(before).decided).toEqual({ start_on_face: true });
      }
    });

  it("lies where it did on a rod along a world axis", () => {
    for (const axis of [[0, 0, 1], [1, 0, 0], [0, 1, 0], [0, 0, -1]]) same(threaded("cylinder", undefined, {}, axis), threaded("cylinder", undefined, { start_on_face: false }, axis));
  });

  it("stays on the world axes with start_on_face false, and on a wall whose making says nothing of it", () => {
    const by: Turn = [[0, 0, 1], 90];
    same(threaded("cylinder", { by, first: true }, { start_on_face: false }), threaded("cylinder"));
    same(threaded("revolved", { by, first: true }), threaded("revolved"));
  });

  it("stays where it was in a design from before, edited too, and a cosmetic thread cut by an edit starts as a new one", () => {
    const by: Turn = [[0, 0, 1], 90];
    const t = threaded("cylinder", { by, first: true });
    const world = threaded("cylinder", { by, first: true }, { start_on_face: false });
    const old = PilotCadOps.fromEntries(kernel, solver, t.ops.entries().map(({ entry: e }) => {
      if (e.kind !== "op" || e.stepId !== t.step) return e;
      const { decided: _, ...rest } = e;
      return rest;
    }));
    const centre = () => measured(old).center_of_mass!;
    expectClose(centre(), world.centre, 1e-6);
    must(old.amend(t.step, { designation: "M10x1.5" }, meta(old, "the same size")));
    expectClose(centre(), world.centre, 1e-6);
    must(old.amend(t.step, { modeled: false }, meta(old, "cosmetic")));
    must(old.amend(t.step, { modeled: true }, meta(old, "cut")));
    expectClose(centre(), t.centre, 1e-6);
    must(old.amend(t.step, { start_on_face: false }, meta(old, "on the world axes")));
    expectClose(centre(), world.centre, 1e-6);
    no(thread(new PilotCadOps(kernel, solver), { face: { step: "x", role: "side" }, start_on_face: "yes" as never }), /start_on_face.*true or false/);
  });
});
