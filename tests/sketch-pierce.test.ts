// sketch.constraint.pierce: a point held where a curve made earlier goes through the sketch's plane. Which crossing is meant is
// said once and kept, also by a curve that is drawn the other way, and a crossing that is lost is never replaced by another.
// On the XZ plane a sketch's y runs to -Z, so a curve there crosses the XY plane where its y is 0, at its x.

import { describe, expect, it } from "vitest";
import { DesignOps, type OpResult } from "../src/ops/cadops.js";
import { box, expectClose, kernel, meta, must, refused, reopened, solver } from "./support.js";

type P = Record<string, any>;
type Said = Pick<OpResult, "created" | "feature"> & P;
const ID = "sketch.constraint.pierce";
const run = (ops: DesignOps, id: string, params: P = {}): Said => must(ops.execute(id, params, meta(ops, id))) as Said;
const no = (ops: DesignOps, params: P, code: Parameters<typeof refused>[1] = "BadParams") => {
  const before = JSON.stringify(ops.entries()), e = refused(ops.execute(ID, params, meta(ops, ID)), code);
  expect(JSON.stringify(ops.entries())).toBe(before);
  return e.what;
};
const read = (ops: DesignOps, id: string, params: P = {}) => must(ops.read(id, params)) as P;
const at = (ops: DesignOps, id: string, sketch = "Section"): [number, number] => (read(ops, "sketch.inspect", { sketch })["points"] as { id: string; at: [number, number] }[]).find((q) => q.id === id)!.at;
const step = (ops: DesignOps, id: string) => ops.getState().steps.find((s) => s.stepId === id)!;
const links = (ops: DesignOps) => read(ops, "sketch.references", { sketch: "Section" })["references"] as P[];

/** A finished sketch "Path" on XZ holding what `draw` draws, and an open one, "Section", on XY with a point at [40, 7]. */
function over(draw: (ops: DesignOps) => Said, plane: unknown = "XY") {
  const ops = new DesignOps(kernel, solver);
  run(ops, "sketch.create", { plane: "XZ", name: "Path" });
  const drawn = draw(ops), curve = (drawn.created!.curves[0] ?? drawn["created"]!["wires"]?.[0]) as string;
  run(ops, "sketch.finish");
  run(ops, "sketch.create", { plane, name: "Section" });
  const point = run(ops, "sketch.point", { point: [40, 7] }).created!.points[0]!;
  return { ops, drawn: drawn.feature, curve: { sketch: "Path", curve }, point };
}
const line = (...points: number[][]) => (ops: DesignOps) => run(ops, "sketch.line", { points });
/** A wave that crosses at x 5, 15 and 25. */
const WAVE = [[0, -5], [5, 0], [10, 5], [15, 0], [20, -5], [25, 0], [30, 5]];
const wave = (ops: DesignOps) => run(ops, "sketch.spline.fit_point", { points: WAVE });
const replays = (ops: DesignOps) => expect(read(reopened(ops), "sketch.inspect", { sketch: "Section" })).toEqual(read(ops, "sketch.inspect", { sketch: "Section" }));

describe(ID, () => {
  it("holds the point on the curve, where it goes through the plane, and follows the curve", () => {
    const { ops, drawn, curve, point } = over(line([10, -10], [20, 10]));
    const r = run(ops, ID, { point, curve });
    expect(r).toMatchObject({ point, crossing: 1, crossings: [{ crossing: 1, way: "down" }] });
    expectClose(r["at"], [15, 0], 1e-9);
    expectClose(at(ops, point), [15, 0], 1e-9);
    expect(links(ops)).toMatchObject([{ link: r["link"], kind: "intersect", status: "current", crossing: { number: 1, of: 1 } }]);
    // It takes both freedoms of the point.
    expect(read(ops, "sketch.solve")).toMatchObject({ dof: 0 });
    run(ops, "sketch.finish");
    must(ops.amend(drawn, { points: [[10, -10], [30, 30]] }, meta(ops, "a flatter path")));
    expectClose(at(ops, point), [15, 0], 1e-9);
    must(ops.amend(drawn, { points: [[12, -10], [12, 30]] }, meta(ops, "upright")));
    expectClose(at(ops, point), [12, 0], 1e-9);
    replays(ops);
    must(ops.undo(meta(ops, "undo")));
    expectClose(at(ops, point), [15, 0], 1e-9);
  });

  it("asks which crossing is meant, takes it by number or by place, and keeps it", () => {
    const { ops, drawn, curve, point } = over(wave);
    expect(no(ops, { point, curve })).toMatch(/3 times: choose one with `crossing` or `near` \(1 at \[5, 0\], 2 at \[15, 0\], 3 at \[25, 0\]\)/);
    expect(no(ops, { point, curve, crossing: 4 })).toMatch(/no crossing 4/);
    no(ops, { point, curve, crossing: 2, near: [5, 0] });
    const r = run(ops, ID, { point, curve, near: [17, 2] });
    expect(r).toMatchObject({ crossing: 2 });
    expect(r["crossings"]).toHaveLength(3);
    expectClose(at(ops, point), [15, 0], 1e-9);
    // Moved by 12 along x, the nearest to [17, 2] is another one; the point stays on the second.
    must(ops.amend(drawn, { points: WAVE.map(([x, y]) => [x! + 12, y!]) }, meta(ops, "further on")));
    expectClose(at(ops, point), [27, 0], 1e-9);
    replays(ops);
  });

  it("stays on its crossing when the curve runs the other way, reversed in place or drawn anew", () => {
    const { ops, drawn, curve, point } = over(wave);
    run(ops, ID, { point, curve, crossing: 1 });
    run(ops, "sketch.finish");
    run(ops, "sketch.spline.reverse", { curve: curve.curve, sketch: "Path" });
    expectClose(at(ops, point), [5, 0], 1e-9);
    must(ops.undo(meta(ops, "undo")));
    must(ops.amend(drawn, { points: [...WAVE].reverse() }, meta(ops, "drawn from the other end")));
    expectClose(at(ops, point), [5, 0], 1e-9);
    replays(ops);
  });

  it("fails where the crossing is lost, says what is left, and holds again when it is back", () => {
    const { ops, drawn, curve, point } = over(wave), pierce = run(ops, ID, { point, curve, crossing: 3 });
    run(ops, "sketch.finish");
    // Only the first crossing is left, 20 mm from the one that was chosen.
    must(ops.amend(drawn, { points: [[0, -5], [5, 0], [10, 5], [15, 6], [20, 7], [25, 8], [30, 9]] }, meta(ops, "no more waves")));
    expect(step(ops, pierce.feature!)).toMatchObject({ status: "failed", error: expect.stringMatching(/once now and did 3 times.*1 at \[5, 0\]/) });
    expect(links(ops)).toMatchObject([{ status: "lost", reason: expect.stringMatching(/choose again/) }]);
    must(ops.amend(drawn, { points: WAVE.map(([x, y]) => [x!, y! - 20]) }, meta(ops, "above the plane")));
    expect(step(ops, pierce.feature!).error).toMatch(/no longer crosses/);
    // Chosen again, it goes on from there.
    must(ops.amend(drawn, { points: [[0, -5], [5, 0], [10, 5], [15, 6], [20, 7], [25, 8], [30, 9]] }, meta(ops, "one crossing")));
    must(ops.amend(pierce.feature!, { crossing: 1 }, meta(ops, "the one there is")));
    expect(step(ops, pierce.feature!).status).toBe("ok");
    expectClose(at(ops, point), [5, 0], 1e-9);
    expect(links(ops)).toMatchObject([{ link: pierce["link"], status: "current" }]);
    replays(ops);
  });

  it("keeps a crossing that stays where it was while others come and go", () => {
    const { ops, drawn, curve, point } = over(line([0, -5], [10, 5]));
    run(ops, ID, { point, curve });
    must(ops.undo(meta(ops, "undo")));
    const two = over(wave), made = run(two.ops, ID, { point: two.point, curve: two.curve, crossing: 2 });
    // The end of the wave cut off after its second crossing, which stays a fit point.
    must(two.ops.amend(two.drawn, { points: WAVE.slice(0, 5) }, meta(two.ops, "shorter")));
    expect(step(two.ops, made.feature!).status).toBe("ok");
    expectClose(at(two.ops, two.point), [15, 0], 1e-9);
    void drawn;
  });

  it("takes arcs, circles, ellipses, closed splines, 3D curves and edges of bodies, exactly", () => {
    const cases: [string, (ops: DesignOps) => Said, [number, number][]][] = [
      ["a circle", (ops) => run(ops, "sketch.circle.center", { center: [20, 6], radius: 10 }), [[12, 0], [28, 0]]],
      ["an arc", (ops) => run(ops, "sketch.arc.center_point", { center: [20, 6], start: [30, 6], sweep: -180 }), [[12, 0], [28, 0]]],
      ["an ellipse", (ops) => run(ops, "sketch.ellipse", { center: [20, 6], major: [40, 6], minor: [20, 16] }), [[4, 0], [36, 0]]],
      ["a 3D line", (ops) => { run(ops, "sketch.options", { sketch_3d: true }); return run(ops, "sketch.line3d", { points: [[10, 4, -3], [16, 8, 3]] }); }, [[13, 6]]],
    ];
    for (const [what, draw, places] of cases) {
      const { ops, curve, point } = over(draw);
      places.forEach(([x, y], i) => {
        // Each crossing by a place near it, whichever number it has.
        const r = run(ops, ID, { point, curve, near: [x + 0.5, y + 1] });
        expectClose(r["at"], [x, y], 1e-9);
        expectClose(at(ops, point), [x, y], 1e-9);
        expect(r["crossings"], what).toHaveLength(places.length);
        if (!i) replays(ops);
        must(ops.undo(meta(ops, "undo")));
      });
    }
    // A closed spline, whose crossings are found to the last digit: each is on the plane.
    const ring = over((ops) => run(ops, "sketch.spline.fit_point", { points: [[0, 0.5], [10, 8], [20, 0.5], [10, -8], [0, 0.5]], periodic: true }));
    expect(run(ring.ops, ID, { point: ring.point, curve: ring.curve, near: [0, 0] })["crossings"]).toHaveLength(2);
  });

  it("holds on an edge of a body, by its role", () => {
    const ops = new DesignOps(kernel, solver), base = box(ops, { p1: [20, 10], distance: 10 });
    const upright = (read(ops, "model.edges", { body: "Box" })["edges"] as P[]).find((e) => Math.abs(e["mid"][2] - 5) < 1e-9 && e["mid"][0] > 19 && e["mid"][1] > 9)!["edge"];
    const cut = run(ops, "construct.plane.offset", { base: "XY", offset: 4, name: "Cut" }).feature;
    void base;
    const made = run(ops, "sketch.create", { plane: cut, name: "Section" });
    expect(made.feature).toBeTruthy();
    const point = run(ops, "sketch.point", { point: [3, 3] }).created!.points[0]!;
    const r = run(ops, ID, { point, curve: { edge: upright } });
    expectClose(r["at"], [20, 10], 1e-9);
    replays(ops);
  });

  it("reads a curve of another component where its placement puts it, the named one where there are several", () => {
    const ops = new DesignOps(kernel, solver);
    const wire = run(ops, "component.create", { name: "Wire", parent: "root", transform: [1, 0, 0, 100, 0, 1, 0, 0, 0, 0, 1, 0] }), component = (wire["component"] ?? wire.feature) as string;
    run(ops, "component.activate", { component });
    run(ops, "sketch.create", { plane: "XZ", name: "Path" });
    const curve = run(ops, "sketch.line", { points: [[10, -10], [20, 10]] }).created!.curves[0]!;
    run(ops, "sketch.finish");
    run(ops, "component.activate", { component: "root" });
    const second = run(ops, "occurrence.copy", { component, parent: "root", translate: [0, 50, 0] });
    run(ops, "sketch.create", { plane: "XY", name: "Section" });
    const point = run(ops, "sketch.point", { point: [40, 7] }).created!.points[0]!;
    expectClose(run(ops, ID, { point, curve: { sketch: "Path", curve } })["at"], [115, 0], 1e-9);
    must(ops.undo(meta(ops, "undo")));
    expectClose(run(ops, ID, { point, curve: { sketch: "Path", curve, path: [(second["occurrence"] ?? second.feature) as string] } })["at"], [115, 50], 1e-9);
    replays(ops);
  });

  it("refuses what has no one place, and what is not made yet", () => {
    const { ops, curve, point } = over(line([10, 0], [20, 0]));
    expect(no(ops, { point, curve })).toMatch(/lies in the sketch's plane/);
    expect(no(ops, { point: "nope", curve })).toMatch(/nope/);
    expect(no(ops, { point, curve: { sketch: "Section", curve: "l1" } })).toMatch(/own/);
    no(ops, { point, curve: { sketch: "Path", curve: "l9" } }, "UnresolvedReference");
    no(ops, { point, curve: { body: { step: "x" } } });
    run(ops, "sketch.finish");
    run(ops, "sketch.create", { plane: "XZ", name: "Later" });
    run(ops, "sketch.line", { points: [[10, -5], [10, 5]] });
    run(ops, "sketch.finish");
    expect(no(ops, { point, curve: { sketch: "Later", curve: "l1" }, sketch: "Section" })).toMatch(/comes after this sketch/);
    const off = over(line([10, 3], [20, 4]));
    expect(no(off.ops, { point: off.point, curve: off.curve })).toMatch(/does not cross/);
  });

  it("keeps the point where it is once its link is frozen or broken", () => {
    for (const command of ["sketch.freeze_link", "sketch.break_link"]) {
      const { ops, drawn, curve, point } = over(line([10, -10], [20, 10])), { link } = run(ops, ID, { point, curve });
      run(ops, command, command === "sketch.freeze_link" ? { link } : { entities: [links(ops)[0]!["points"][0]] });
      must(ops.amend(drawn, { points: [[30, -10], [40, 10]] }, meta(ops, "elsewhere")));
      expectClose(at(ops, point), [15, 0], 1e-9);
      replays(ops);
    }
  });

  it("takes another curve by an amend, which keeps the ids of what it made", () => {
    const { ops, curve, point } = over((o) => { run(o, "sketch.line", { points: [[30, -5], [30, 5]] }); return run(o, "sketch.line", { points: [[10, -5], [10, 5]], connect: false }); });
    const made = run(ops, ID, { point, curve });
    const other = { sketch: "Path", curve: "l1" };
    expect(refused(ops.execute("sketch.repair_link", { link: made["link"], ref: other }, meta(ops, "repair")), "BadParams").what).toMatch(/amend step/);
    must(ops.amend(made.feature!, { curve: other }, meta(ops, "the other line")));
    expectClose(at(ops, point), [30, 0], 1e-9);
    expect(links(ops)).toMatchObject([{ link: made["link"], status: "current" }]);
  });

  it("carries the feature built on the sketch along", () => {
    const { ops, drawn, curve } = over(line([10, -10], [20, 10]));
    const c = run(ops, "sketch.circle.center", { center: [0, 30], radius: 3 }).created!.curves[0]!;
    run(ops, ID, { point: `${c}.center`, curve });
    run(ops, "sketch.finish");
    run(ops, "solid.extrude", { distance: 5, name: "Peg" });
    const middle = () => read(ops, "inspect.measure", { body: "Peg" })["bodies"][0].measures.center_of_mass as number[];
    expectClose(middle().slice(0, 2), [15, 0], 1e-6);
    must(ops.amend(drawn, { points: [[10, -10], [50, 10]] }, meta(ops, "a longer way")));
    expectClose(middle().slice(0, 2), [30, 0], 1e-6);
  });
});
