// sketch.fit_curves_to_section and sketch.section_deviation: a body's outline on a sketch's plane as free curves within a
// tolerance, and how far off they are later (docs/plans/2027-01-01-agent-command-interfaces.md).

import { describe, expect, it } from "vitest";
import { DesignOps, type OpResult } from "../src/ops/cadops.js";
import { stlBinary } from "../src/ops/stl.js";
import { curveDistance } from "../src/sketch/ends.js";
import { contoursOf, fitContour, type SectionEdge } from "../src/sketch/sectionFit.js";
import { box, expectClose, kernel, meta, must, refused, reopened, solver } from "./support.js";

type P = Record<string, any>;
type V2 = [number, number];
const ID = "sketch.fit_curves_to_section";
const run = (ops: DesignOps, id: string, params: P = {}): OpResult & P => must(ops.execute(id, params, meta(ops, id))) as OpResult & P;
const read = (ops: DesignOps, id: string, params: P = {}) => must(ops.read(id, params)) as P;
const shown = (ops: DesignOps, sketch = "Cut") => read(ops, "sketch.inspect", { sketch });
const model = (ops: DesignOps, sketch: string) => (ops as any).state.sketches.get(sketch).model;
const off = (ops: DesignOps) => read(ops, "sketch.section_deviation", { sketch: "Cut" })["fits"][0] as P;
const types = (ops: DesignOps) => (shown(ops)["curves"] as P[]).map((c) => c["type"]).sort();

/** A cylinder of radius 10 about z, 40 high. */
function pin(ops = new DesignOps(kernel, solver), radius = 10) {
  run(ops, "sketch.create", { plane: "XY", name: "Base" });
  run(ops, "sketch.circle.center", { center: [0, 0], radius });
  run(ops, "sketch.finish");
  return { ops, step: run(ops, "solid.extrude", { distance: 40, name: "Pin" }).feature! };
}
const level = (z: number) => ({ origin: [0, 0, z], x_dir: [1, 0, 0], y_dir: [0, 1, 0] });
const cut = (ops: DesignOps, plane: P | string) => run(ops, "sketch.create", { plane, name: "Cut" }).feature!;

/** The walls over an outline between two heights, each wall two triangles, closed by a fan at each end. */
function prism(ops: DesignOps, outline: readonly V2[], name = "Scan", high = 30): string {
  const n = outline.length, mid = outline.reduce((s, p) => [s[0] + p[0] / n, s[1] + p[1] / n], [0, 0]), at: number[] = [], tri: number[] = [];
  for (const z of [0, high]) for (const p of [...outline, mid]) at.push(p[0]!, p[1]!, z);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, up = n + 1;
    tri.push(i, j, j + up, i, j + up, i + up, n, j, i, n + up, i + up, j + up);
  }
  const { asset } = must(ops.addAsset(stlBinary([{ positions: Float64Array.from(at), indices: Uint32Array.from(tri) } as never], name).bytes));
  run(ops, "file.insert_mesh", { path: asset, name, units: "mm", gap: 0 });
  return ops.getState().bodies.find((b) => b.name === name)!.step;
}
const round = (n: number, r: number, c: V2 = [0, 0]): V2[] => Array.from({ length: n }, (_, k) => [c[0] + r * Math.cos((2 * Math.PI * k) / n), c[1] + r * Math.sin((2 * Math.PI * k) / n)]);

describe(ID, () => {
  it("draws a cylinder's circle, free and unlinked, as upstream does", () => {
    const { ops, step } = pin(), sketch = cut(ops, level(10)), before = ops.entries().length;
    const r = run(ops, ID, { body: { step } });
    expect(ops.entries().length).toBe(before + 1);
    expect(r).toMatchObject({ body: { name: "Pin", kind: "solid" }, contours: [{ closed: true, exact: true, deviation_mm: 0 }], left_out: { small: 0, drawn_already: 0 } });
    expectClose(r["contours"][0].length_mm, 20 * Math.PI, 1e-3);
    expect(r["contours"][0].curves).toEqual(r.created!.curves);
    expect(model(ops, sketch).links ?? []).toEqual([]);
    expect(shown(ops)["curves"]).toMatchObject([{ type: "circle", radius: expect.closeTo(10, 9) }]);
    // A second call finds them drawn.
    expect(refused(ops.execute(ID, { body: { step } }, meta(ops, "again")), "BadParams").what).toMatch(/has these curves of Pin already/);
  });

  it("counts the curves the sketch had of the section already when it measures again", () => {
    const ops = new DesignOps(kernel, solver), step = run(ops, "solid.box", { center: [0, 0, 5], length: 10, width: 10, height: 10, name: "Cube" }).feature!;
    run(ops, "solid.hole", { position: [0, 0, 10], direction: [0, 0, -1], diameter: 2 });
    cut(ops, level(5));
    const own = run(ops, "sketch.circle.center", { center: [0, 0], radius: 1 }).created!.curves[0]!;
    const r = run(ops, ID, { body: { step } });
    expect(r["left_out"]).toMatchObject({ drawn_already: 1 });
    expect(off(ops)).toMatchObject({ status: "within", gone: [], curves: expect.arrayContaining([own]) });
    expect(off(ops)["deviation_mm"]).toBeLessThan(1e-5);
    expect(read(reopened(ops), "sketch.section_deviation", { sketch: "Cut" })["fits"][0]).toEqual(off(ops));
    run(ops, "sketch.delete", { entities: [own] });
    expect(off(ops)).toMatchObject({ status: "off", gone: [own] });
  });

  it("joins an outline's lines and arcs in shared points, and takes dimensions", () => {
    const ops = new DesignOps(kernel, solver), { extrude } = box(ops, { p1: [30, 20], distance: 15 });
    const edges = (read(ops, "model.edges", { body: "Box" })["edges"] as P[]).filter((e) => Math.abs(e["mid"][2] - 7.5) < 1e-6);
    expect(edges.length).toBe(4);
    run(ops, "solid.fillet", { edges: edges.map((e) => e["edge"]), radius: 3 });
    const sketch = cut(ops, level(5)), r = run(ops, ID, { body: { step: extrude.feature } });
    expect(types(ops)).toEqual(["arc", "arc", "arc", "arc", "line", "line", "line", "line"]);
    expect(r["contours"]).toMatchObject([{ closed: true, exact: true }]);
    expect(r["deviation_mm"]).toBeLessThan(1e-5);
    // Eight joints, four centres and the sketch's origin.
    expect(model(ops, sketch).points.length).toBe(13);
    expect(shown(ops)["profiles"].length).toBe(1);
    const line = (shown(ops)["curves"] as P[]).find((c) => c["type"] === "line")!["id"];
    run(ops, "sketch.dimension", { entities: [line], type: "length", value: 12 });
    run(ops, "sketch.finish");
    expect(run(ops, "solid.extrude", { distance: 2, name: "Plate" }).feature).toBeTruthy();
  });

  it("keeps a slanted cut of a cylinder as an ellipse, and as arcs within the tolerance where asked", () => {
    for (const curves of ["auto", "arcs"] as const) {
      const { ops, step } = pin(), sketch = cut(ops, { origin: [0, 0, 20], x_dir: [1, 0, 0], y_dir: [0, 0.8, 0.6] });
      const r = run(ops, ID, { body: { step }, curves, tolerance: 0.02 });
      expect(r["contours"]).toMatchObject([{ closed: true, exact: false }]);
      expect(r["deviation_mm"]).toBeLessThanOrEqual(0.02);
      if (curves === "auto") {
        expect(types(ops)).toEqual(["ellipse"]);
        expect(r["deviation_mm"]).toBeLessThan(1e-3);
      } else {
        expect(new Set(types(ops))).toEqual(new Set(["arc"]));
        expect(types(ops).length).toBeLessThan(25);
      }
      // By the ellipse's own formula, not by the code that measured it: x = 10 cos t, y = 12.5 sin t.
      const m = model(ops, sketch);
      for (let k = 0; k < 360; k++) {
        const t = (k * Math.PI) / 180, p: V2 = [10 * Math.cos(t), 12.5 * Math.sin(t)];
        expect(Math.min(...m.curves.map((c: never) => curveDistance(m, c, p)))).toBeLessThan(0.0205);
      }
    }
  });

  it("follows a free curve with fewer points the larger the tolerance, and never past it", () => {
    const build = () => {
      const ops = new DesignOps(kernel, solver);
      run(ops, "sketch.create", { plane: "XY", name: "Base" });
      const s = run(ops, "sketch.spline.fit_point", { points: [[0, 0], [10, 8], [22, -3], [30, 6], [40, 0]] }).created!.curves[0]!;
      run(ops, "sketch.line", { points: [`${s}.end`, [40, -20], [0, -20], `${s}.start`] });
      run(ops, "sketch.finish");
      return { ops, step: run(ops, "solid.extrude", { distance: 10, name: "Wave" }).feature! };
    };
    const points = [0.5, 0.05, 0.001].map((tolerance) => {
      const { ops, step } = build();
      const sketch = cut(ops, level(4)), r = run(ops, ID, { body: { step }, tolerance });
      expect(r["contours"]).toMatchObject([{ closed: true, exact: false }]);
      expect(r["deviation_mm"]).toBeLessThanOrEqual(tolerance);
      expect(types(ops)).toEqual(["line", "line", "line", "spline"]);
      expect(shown(ops)["profiles"].length).toBe(1);
      return model(ops, sketch).curves.find((c: P) => c["type"] === "spline").points.length as number;
    });
    expect(points[0]).toBeLessThanOrEqual(points[1]!);
    expect(points[1]).toBeLessThan(points[2]!);
  });

  it("takes only the contours meant, and says what it leaves out", () => {
    const ops = new DesignOps(kernel, solver);
    run(ops, "sketch.create", { plane: "XY", name: "Base" });
    run(ops, "sketch.rectangle.two_point", { p0: [0, 0], p1: [40, 20] });
    run(ops, "sketch.circle.center", { center: [10, 10], radius: 4 });
    run(ops, "sketch.circle.center", { center: [30, 10], radius: 0.5 });
    run(ops, "sketch.finish");
    const profile = (shown(ops, "Base")["profiles"] as P[]).reduce((a, b) => (b["area"] > a["area"] ? b : a));
    const step = run(ops, "solid.extrude", { distance: 10, profiles: [profile["index"] ?? 0], name: "Plate" }).feature!;
    cut(ops, level(5));
    const one = run(ops, ID, { body: { step }, near: [[14.2, 10]] });
    expect(one["contours"].length).toBe(1);
    expect(shown(ops)["curves"]).toMatchObject([{ type: "circle", radius: expect.closeTo(4, 9) }]);
    const all = run(ops, ID, { body: { step }, tolerance: 2, construction: true });
    expect(all["left_out"]).toEqual({ small: 1, drawn_already: 1 });
    expect((shown(ops)["curves"] as P[]).filter((c) => c["construction"]).length).toBe(4);
  });

  it("finds the rounds and the straight sides a mesh was made from", () => {
    const ops = new DesignOps(kernel, solver), step = prism(ops, round(64, 12)), sketch = cut(ops, level(7));
    const r = run(ops, ID, { body: { step } });
    expect(r).toMatchObject({ body: { name: "Scan", kind: "mesh" }, contours: [{ closed: true, exact: false }] });
    expect(types(ops)).toEqual(["circle"]);
    expectClose(model(ops, sketch).curves[0].r, 12, 1e-4);
    expect(r["deviation_mm"]).toBeLessThan(1e-4);
    // The facets are inside the circle by 12·(1 − cos(π/64)).
    expectClose(r["contours"][0].facets_mm, 12 * (1 - Math.cos(Math.PI / 64)), 2e-4);
    // A hexagon has six corners, and no round.
    const nut = new DesignOps(kernel, solver), hex = prism(nut, round(6, 8));
    cut(nut, level(7)), run(nut, ID, { body: { step: hex } });
    expect(types(nut)).toEqual(Array(6).fill("line"));
  });

  it("fits a mesh of a rounded plate by four lines and four arcs", () => {
    const corner = (cx: number, cy: number, from: number): V2[] => Array.from({ length: 9 }, (_, k) => { const t = from + (k * Math.PI) / 16; return [cx + 5 * Math.cos(t), cy + 5 * Math.sin(t)]; });
    const outline = [...corner(35, 15, 0), ...corner(5, 15, Math.PI / 2), ...corner(5, 5, Math.PI), ...corner(35, 5, 1.5 * Math.PI)];
    const ops = new DesignOps(kernel, solver), step = prism(ops, outline), sketch = cut(ops, level(7)), r = run(ops, ID, { body: { step } });
    expect(types(ops)).toEqual(["arc", "arc", "arc", "arc", "line", "line", "line", "line"]);
    expect(r["deviation_mm"]).toBeLessThan(1e-3);
    const m = model(ops, sketch);
    for (const c of m.curves.filter((c: P) => c["type"] === "arc")) {
      const at = (id: string) => m.points.find((q: P) => q["id"] === id).pos as V2, [o, a] = [at(c.center), at(c.start)];
      expectClose(Math.hypot(a[0] - o[0], a[1] - o[1]), 5, 1e-2);
    }
    expect(shown(ops)["profiles"].length).toBe(1);
  });

  it("stays as it is when the body changes or goes, and an amend fits it again", () => {
    const { ops, step } = pin();
    cut(ops, level(10));
    const fit = run(ops, ID, { body: { step } }).feature!, drawn = shown(ops)["curves"];
    expect(off(ops)).toMatchObject({ step: fit, body: "Pin", status: "within", deviation_then: 0, gone: [] });
    run(ops, "sketch.finish");
    // The base circle grows by 1 mm in radius.
    const base = (ops as any).folded.steps.find((s: P) => s["command"] === "sketch.circle.center").stepId as string;
    must(ops.amend(base, { radius: 11 }, meta(ops, "wider")));
    expect(shown(ops)["curves"]).toEqual(drawn);
    const now = off(ops);
    expect(now).toMatchObject({ status: "off", deviation_then: 0 });
    expectClose(now["deviation_mm"], 1, 2e-4);
    must(ops.amend(fit, { tolerance: 0.02 }, meta(ops, "fit again")));
    expect(shown(ops)["curves"]).toMatchObject([{ id: (drawn as P[])[0]!["id"], radius: expect.closeTo(11, 9) }]);
    expect(off(ops)).toMatchObject({ status: "within", tolerance: 0.02 });
    must(ops.retract(step, meta(ops, "no pin")));
    expect(shown(ops)["curves"]).toMatchObject([{ radius: expect.closeTo(11, 9) }]);
    expect(off(ops)).toMatchObject({ status: "lost", reason: expect.stringMatching(/not on the path/) });
    expect(shown(reopened(ops))).toEqual(shown(ops));
  });

  it("measures curves as they were edited since, and tells those that are gone", () => {
    const ops = new DesignOps(kernel, solver), { extrude } = box(ops, { p1: [30, 20], distance: 15 });
    cut(ops, level(5));
    const ids = run(ops, ID, { body: { step: extrude.feature } }).created!.curves;
    expect(off(ops)["status"]).toBe("within");
    const corner = (shown(ops)["curves"] as P[])[0]!["start_at"] as V2;
    run(ops, "sketch.move_points", { moves: [{ point: (shown(ops)["curves"] as P[])[0]!["start"], to: [corner[0] + 0.3, corner[1]] }] });
    const moved = off(ops);
    expect(moved["status"]).toBe("off");
    expect(moved["deviation_mm"]).toBeGreaterThan(0.2);
    expect(moved["deviation_mm"]).toBeLessThanOrEqual(0.3 + 1e-6);
    run(ops, "sketch.delete", { entities: [ids[1]!] });
    expect(off(ops)).toMatchObject({ status: "off", gone: [ids[1]] });
  });

  it("refuses a plane that misses, a tolerance out of range and a body made later, and leaves nothing behind", () => {
    const { ops, step } = pin();
    cut(ops, level(100));
    const before = JSON.stringify(ops.entries());
    const no = (params: P) => ops.execute(ID, params, meta(ops, "no"));
    expect(refused(no({ body: { step } }), "BadParams").what).toMatch(/Pin does not meet this sketch's plane/);
    expect(refused(no({ body: { step }, tolerance: 0 }), "BadParams").what).toMatch(/tolerance/);
    expect(refused(no({ body: "Pin" }), "BadParams").what).toMatch(/body/);
    expect(no({ body: { step: "nope" } }).ok).toBe(false);
    expect(JSON.stringify(ops.entries())).toBe(before);
  });

  it("joins pieces that come in any order and any direction", () => {
    const edge = (from: string, to: string, a: V2, b: V2): SectionEdge => ({ from, to, piece: { kind: "line", a, b } });
    const [loop, ...rest] = contoursOf([edge("a", "b", [0, 0], [2, 0]), edge("c", "d", [4, 3], [0, 3]), edge("c", "b2", [4, 3], [4, 0]), edge("b2", "b", [4, 0], [2, 0]), edge("a", "d", [0, 0], [0, 3])]);
    expect(rest).toEqual([]);
    expect(loop!.closed).toBe(true);
    // The side that came in two parts is one line.
    expect(fitContour(loop!, 0.01, "auto").curves.length).toBe(4);
  });
});
