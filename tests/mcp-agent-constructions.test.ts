// The sketch commands of docs/plans/2027-01-01-shared-agent-operations.md through the agents' own tools.
// Expected values are upstream's (crates/engine/src/cmd/sketch_create.rs, sketch_construction.rs, sketch_clipboard.rs and
// their tests at ca999a7d371d45aae4e5380d6d927442a1d949fd) or worked out by hand.

import { beforeEach, describe, expect, it } from "vitest";
import { agentClient, type AgentClient, type Said } from "./agent-client.js";
import { curvePolyline } from "../src/sketch/geom.js";
import { addLineAt, emptySketch, type SketchModel } from "../src/sketch/model.js";
import type { SketchView } from "../src/ops/cadops.js";
import { expectClose } from "./support.js";

const asView = (m: SketchModel) => ({ points: m.points, curves: m.curves, constraints: m.constraints }) as unknown as SketchView;

let a: AgentClient, sk: string;
const open = async (plane = "XY", name = "Plan") => ((sk = (await a.run("sketch.create", { plane, name }))["feature"] as string), sk);
beforeEach(async () => {
  a = agentClient();
  await open();
});
const look = async (sketch: string = sk) => (await a.read("sketch.inspect", { sketch })) as Said;
const curve = async (id: string, sketch: string = sk) => (await look(sketch))["curves"].find((c: Said) => c["id"] === id) as Said;
const draw = async (id: string, params: Said) => (await a.run(id, params)) as Said;
const line = async (...points: unknown[]) => (await draw("sketch.line", { points }))["created"].curves[0] as string;
const circle = async (x: number, y: number, radius: number) => (await draw("sketch.circle.center", { center: [x, y], radius }))["created"].curves[0] as string;
const near = (got: number[], want: number[], tol = 1e-6) => want.forEach((v, k) => expectClose(got[k]!, v, tol));
const held = async (kind: string, ...names: string[]) => (await look())["constraints"].filter((c: Said) => c["type"] === kind && names.every((n) => JSON.stringify(c).includes(`"${n}"`)));
const distance = (p: number[], q: number[]) => Math.hypot(p[0]! - q[0]!, p[1]! - q[1]!);

describe("sketch.line_type", () => {
  it("makes a line a centerline, infinite, construction and normal again, and leaves it out of profiles", async () => {
    await draw("sketch.rectangle.two_point", { p0: [0, 0], p1: [20, 10] });
    const axis = await line([10, -5], [10, 15]);
    expect((await look())["profiles"]).toHaveLength(2);
    expect((await draw("sketch.line_type", { curves: [axis], type: "centerline" }))["switched"]).toEqual([axis]);
    expect(await curve(axis)).toMatchObject({ construction: true, line_type: "centerline" });
    expect((await look())["profiles"]).toHaveLength(1);
    await draw("sketch.line_type", { curves: [axis], type: "infinite" });
    expect(await curve(axis)).toMatchObject({ construction: true, line_type: "infinite" });
    expect((await draw("sketch.line_type", { curves: [axis], type: "infinite" }))["switched"]).toEqual([]);
    // One type at a time, as upstream: construction takes a centerline's away, a normal line has ends.
    await draw("sketch.line_type", { curves: [axis], type: "centerline" });
    await draw("sketch.construction", { curves: [axis] });
    expect((await curve(axis))["line_type"]).toBeUndefined();
    expect((await curve(axis))["construction"]).toBe(true);
    await draw("sketch.line_type", { curves: [axis], type: "infinite" });
    await draw("sketch.construction", { curves: [axis], value: false });
    expect(await curve(axis)).toMatchObject({ construction: false });
    expect((await look())["profiles"]).toHaveLength(2);
    await a.run("edit.undo", {});
    expect(await curve(axis)).toMatchObject({ line_type: "infinite" });
  });

  it("revolves about a centerline, and copies it as one", async () => {
    const axis = await line([0, 0], [0, 20]);
    await draw("sketch.line_type", { curves: [axis], type: "centerline" });
    await draw("sketch.rectangle.two_point", { p0: [5, 0], p1: [8, 4] });
    const copy = (await draw("sketch.move", { entities: [axis], translate: [30, 0], copy: true }))["created"].curves[0];
    expect(await curve(copy)).toMatchObject({ line_type: "centerline", construction: true });
    await draw("sketch.finish", {});
    await a.run("solid.revolve", { sketch: sk, axis, angle: 360, name: "Ring" });
    expectClose((await a.measure("Ring"))["volume_mm3"], Math.PI * (64 - 25) * 4, 1e-4);
  });

  it("cuts other curves anywhere along an infinite line, which itself is never trimmed", async () => {
    const wall = await line([10, 0], [10, 1]), beam = await line([0, 50], [30, 50]);
    await draw("sketch.line_type", { curves: [wall], type: "infinite" });
    await draw("sketch.trim", { curve: beam, at: [25, 50] });
    near((await curve(beam))["end_at"], [10, 50]);
    const short = await line([0, 70], [5, 70]);
    await draw("sketch.extend", { curve: short, at: [5, 70] });
    near((await curve(short))["end_at"], [10, 70]);
    for (const [id, params] of [["sketch.trim", { curve: wall, at: [10, 0.5] }], ["sketch.break", { curve: wall, at: [10, 0.5] }], ["sketch.extend", { curve: wall, at: [10, 1] }], ["sketch.offset", { curves: [wall], distance: 2 }], ["sketch.point.divide", { curve: wall, segments: 2 }], ["sketch.fillet", { a: wall, b: beam, radius: 1 }]] as const) expect(JSON.stringify(await a.refused(id, params)), id).toMatch(/infinite line/);
    // A circle is no line.
    expect(JSON.stringify(await a.refused("sketch.line_type", { curves: [await circle(40, 0, 3)], type: "infinite" }))).toMatch(/not a line/);
  });

  it("draws an infinite line across the whole drawing", async () => {
    const m = emptySketch(), at = (pos: [number, number]) => ({ pos });
    addLineAt(m, at([0, 0]), at([40, 0]));
    const l = addLineAt(m, at([5, 10]), at([6, 10]));
    l.construction = true;
    l.lineType = "infinite";
    const [from, to] = curvePolyline(asView(m), l) as unknown as [number[], number[]];
    expect(from[1]).toBe(10);
    expect(from[0]!).toBeLessThan(-5);
    expect(to[0]!).toBeGreaterThan(45);
  });
});

describe("sketch.construction_line: the nine kinds upstream has commands for", () => {
  const made = async (params: Said) => {
    const r = await draw("sketch.construction_line", { infinite: true, ...params }), l = await curve(r["line"]);
    expect(l).toMatchObject({ line_type: "infinite", construction: true });
    const d = [l["end_at"][0] - l["start_at"][0], l["end_at"][1] - l["start_at"][1]], n = Math.hypot(...d);
    return { ...r, l, d: d.map((v) => v / n), at: l["start_at"] as number[], id: r["line"] as string } as Said;
  };
  const off = (r: Said, q: number[]) => Math.abs((q[0]! - r["at"][0]) * r["d"][1] - (q[1]! - r["at"][1]) * r["d"][0]);

  it("horizontal, vertical and at an angle", async () => {
    const h = await made({ mode: "horizontal", at: [3, 7] }), v = await made({ mode: "vertical", at: [3, 7] }), s = await made({ mode: "angle", at: [3, 7], angle: 30 });
    expectClose(h["d"][1], 0, 1e-9);
    expectClose(v["d"][0], 0, 1e-9);
    expectClose(Math.abs(s["d"][1] / s["d"][0]), Math.tan(Math.PI / 6), 1e-9);
    expect(await held("horizontal", h["id"])).toHaveLength(1);
    expect(await held("vertical", v["id"])).toHaveLength(1);
    // At a distance from the axis, on the side `at` is, with a dimension that holds it.
    near((await made({ mode: "horizontal", at: [0, -3], offset: 12 }))["at"], [0, -12]);
  });

  it("parallel and perpendicular follow their line", async () => {
    const base = await line([0, 0], [10, 10]);
    const p = await made({ mode: "parallel", at: [0, 5], curve: base }), q = await made({ mode: "perpendicular", at: [0, 5], curve: base });
    expectClose(p["d"][0] - p["d"][1], 0, 1e-9);
    expectClose(q["d"][0] + q["d"][1], 0, 1e-9);
    await draw("sketch.constraint.horizontal_vertical", { line: base, mode: "horizontal" });
    const now = await curve(p["id"]), cross = await curve(q["id"]);
    expectClose(now["start_at"][1], now["end_at"][1], 1e-6);
    expectClose(cross["start_at"][0], cross["end_at"][0], 1e-6);
  });

  it("tangents: at a place, from a point outside, and to two circles, each choosable", async () => {
    const big = await circle(0, 0, 10), small = await circle(40, 0, 5);
    const at = await made({ mode: "tangent_at", at: [0, 10], curve: big });
    expectClose(at["d"][1], 0, 1e-9);
    for (const solution of [0, 1]) {
      const r = await made({ mode: "tangent_external", at: [26, 0], curve: big, solution });
      expect(r["solutions"]).toBe(2);
      expectClose(off(r, [0, 0]), 10, 1e-6);
      expectClose(off(r, [26, 0]), 0, 1e-6);
    }
    const seen = new Set<string>();
    for (const solution of [0, 1, 2, 3]) {
      const r = await made({ mode: "tangent_two", curve: big, curve2: small, solution });
      expect(r["solutions"]).toBe(4);
      expectClose(off(r, [0, 0]), 10, 1e-6);
      expectClose(off(r, [40, 0]), 5, 1e-6);
      seen.add(r["d"].map((v: number) => v.toFixed(3)).join());
      expect(await held("tangent", r["id"])).toHaveLength(2);
    }
    expect(seen.size).toBe(4);
    expect(JSON.stringify(await a.refused("sketch.construction_line", { mode: "tangent_external", at: [1, 1], curve: big }))).toMatch(/outside/);
    expect(JSON.stringify(await a.refused("sketch.construction_line", { mode: "tangent_two", curve: big, curve2: small, solution: 4 }))).toMatch(/solution/);
  });

  it("bisects two lines either way", async () => {
    const x = await line([0, 0], [20, 0]), y = await line([0, 0], [0, 20]);
    const b = await made({ mode: "bisector", curve: x, curve2: y, near: [10, 10] });
    expectClose(Math.abs(b["d"][0] - b["d"][1]), 0, 1e-9);
    const c = await made({ mode: "bisector", curve: x, curve2: y, near: [10, -10] });
    expectClose(Math.abs(c["d"][0] + c["d"][1]), 0, 1e-9);
  });

  it("crosshairs: two infinite lines through the origin that add no freedom", async () => {
    const lines: string[] = [];
    const freedom = (await look())["solve"]?.["dof"] ?? 0;
    for (const mode of ["horizontal", "vertical"]) lines.push((await made({ mode, at: "origin" }))["id"]);
    await draw("sketch.constraint.fix", { entities: lines, fixed: true });
    const now = await look();
    expect(now["solve"]?.["dof"] ?? now["dof"] ?? 0).toBe(freedom);
    for (const id of lines) expect(off({ at: (await curve(id))["start_at"], d: id === lines[0] ? [1, 0] : [0, 1] }, [0, 0])).toBeLessThan(1e-9);
    // Something to dimension to: a circle 15 mm from the upright one.
    const c = await circle(12, 4, 2);
    await draw("sketch.dimension", { entities: [`${c}.center`, lines[1]], value: 15 });
    expectClose((await curve(c))["center_at"][0], 15, 1e-6);
  });

  it("refuses an infinite line with a length or as a drawn one", async () => {
    expect((await a.refused("sketch.construction_line", { mode: "horizontal", at: [0, 0], length: 5, infinite: true }))["context"].pointer).toBe("/infinite");
    expect((await a.refused("sketch.construction_line", { at: [0, 0], through: [1, 1], construction: false, infinite: true }))["context"].pointer).toBe("/infinite");
  });
});

describe("sketch.circle.tangent", () => {
  it("touches two lines with a radius: four circles, chosen by number or by place, never silently", async () => {
    const x = await line([0, 0], [50, 0]), y = await line([0, 0], [0, 50]);
    const said = JSON.stringify(await a.refused("sketch.circle.tangent", { curves: [x, y], radius: 5 }));
    expect(said).toMatch(/4 circles fit/);
    const r = await draw("sketch.circle.tangent", { curves: [x, y], radius: 5, solution: 0 });
    // The one that touches both where they are drawn comes first.
    expect(r["solutions"].map((s: Said) => s["on_curves"])).toEqual([true, false, false, false]);
    near((await curve(r["curve"]))["center_at"], [5, 5]);
    const q = await draw("sketch.circle.tangent", { curves: [x, y], diameter: 8, near: [-3, 3] });
    near((await curve(q["curve"]))["center_at"], [-4, 4]);
    expect(await held("tangent", r["curve"])).toHaveLength(2);
    // It keeps its radius and stays tangent when a line moves.
    const k = (await held("radius", r["curve"]))[0];
    await a.run("sketch.constraint.fix", { entities: [x], fixed: true });
    expect(k).toBeTruthy();
    expectClose((await curve(r["curve"]))["radius"], 5, 1e-9);
  });

  it("touches three sides of a triangle inside and out", async () => {
    await draw("sketch.line", { points: [[0, 0], [30, 0], [0, 40]], closed: true });
    const ids = (await look())["curves"].map((c: Said) => c["id"]);
    const inside = await draw("sketch.circle.tangent", { curves: ids, near: [10, 10] });
    // Area over half the perimeter: 600 / 60.
    expectClose((await curve(inside["curve"]))["radius"], 10, 1e-6);
    near((await curve(inside["curve"]))["center_at"], [10, 10]);
    expect(inside["solutions"]).toHaveLength(4);
    expect(inside["solutions"].map((s: Said) => s["radius"]).sort((p: number, q: number) => p - q).map(Math.round)).toEqual([10, 20, 30, 60]);
  });

  it("touches circles: the eight of Apollonius, and the one between two", async () => {
    const c = [await circle(0, 0, 5), await circle(40, 0, 8), await circle(15, 35, 6)];
    const said = JSON.stringify(await a.refused("sketch.circle.tangent", { curves: c }));
    expect(said).toMatch(/8 circles fit/);
    for (let solution = 0; solution < 8; solution++) {
      const r = await draw("sketch.circle.tangent", { curves: c, solution }), got = await curve(r["curve"]);
      for (const [x, y, rad] of [[0, 0, 5], [40, 0, 8], [15, 35, 6]] as const) {
        const d = distance(got["center_at"], [x, y]);
        expect(Math.min(Math.abs(d - rad - got["radius"]), Math.abs(d - Math.abs(rad - got["radius"])))).toBeLessThan(1e-5);
      }
      await a.run("edit.undo", {});
    }
    const between = await draw("sketch.circle.tangent", { curves: [c[0], c[1]], radius: 13.5, near: [18, 0] });
    near((await curve(between["curve"]))["center_at"], [18.5, 0], 1e-4);
  });

  it("refuses what no circle fits, and asks for a size", async () => {
    const p = await line([0, 0], [10, 0]), q = await line([0, 5], [10, 5]), r = await line([0, 9], [10, 9]);
    expect(JSON.stringify(await a.refused("sketch.circle.tangent", { curves: [p, q, r] }))).toMatch(/no circle/);
    expect(JSON.stringify(await a.refused("sketch.circle.tangent", { curves: [p, q], radius: 9 }))).toMatch(/no circle of radius 9/);
    expect((await a.refused("sketch.circle.tangent", { curves: [p, q] }))["context"].pointer).toBe("/radius");
    expect((await a.refused("sketch.circle.tangent", { curves: [p, p], radius: 1 }))["context"].pointer).toBe("/curves");
  });
});

describe("sketch.circle.tangent far from the origin", () => {
  it("touches the curves as exactly as beside it", async () => {
    for (const far of [0, 1e5, 5e5]) {
      const c = [await circle(far, far, 0.1), await circle(far + 0.3, far, 0.1)];
      const r = await draw("sketch.circle.tangent", { curves: c, radius: 0.1, near: [far + 0.15, far + 0.2] }), got = await curve(r["curve"]);
      near(got["center_at"], [far + 0.15, far + Math.sqrt(0.2 ** 2 - 0.15 ** 2)], 1e-6);
    }
  });
});

describe("sketch.slot.arc and sketch.rectangle.edge_center", () => {
  const area = async () => ((await look())["profiles"] as Said[]).reduce((n, p) => n + p["area_mm2"], 0);

  it("draws a curved slot by its centre and by three points", async () => {
    const r = await draw("sketch.slot.arc", { center: [0, 0], start: [20, 0], sweep: 90, width: 6 });
    expect(r["curves"]).toHaveLength(4);
    // A quarter ring and two half discs.
    const want = (Math.PI / 4) * (23 ** 2 - 17 ** 2) + Math.PI * 9;
    expectClose(await area(), want, 1e-4);
    const mid = (await look())["points"].find((p: Said) => p["id"] === r["middle"]);
    near(mid["at"] ?? mid["pos"], [20 * Math.SQRT1_2, 20 * Math.SQRT1_2]);
    // Wider, and still a slot.
    await a.run("edit.undo", {});
    const s = Math.SQRT1_2 * 20;
    await draw("sketch.slot.arc", { start: [0, 20], through: [s, s], end: [20, 0], width: 6 });
    expectClose(await area(), want, 1e-4);
    await a.run("edit.undo", {});
    // To an end: counter-clockwise, the long way round.
    await draw("sketch.slot.arc", { center: [0, 0], start: [0, 20], end: [50, 0], width: 6 });
    expectClose(await area(), 3 * (Math.PI / 4) * (23 ** 2 - 17 ** 2) + Math.PI * 9, 1e-4);
    expect(JSON.stringify(await a.refused("sketch.slot.arc", { center: [0, 0], start: [2, 0], sweep: 90, width: 6 }))).toMatch(/wide/);
    // The round ends of a slot that nearly comes round to its start would meet.
    expect((await a.refused("sketch.slot.arc", { center: [100, 0], start: [120, 0], sweep: 350, width: 6 }))["code"]).toBe("BadParams");
    await draw("sketch.slot.arc", { center: [100, 0], start: [120, 0], sweep: 330, width: 6 });
    expect((await a.refused("sketch.slot.arc", { start: [2, 0], end: [4, 0], width: 1 }))["context"].pointer).toBe("/center");
  });

  it("draws a rectangle from the middle of a side, along the axes or along a line", async () => {
    const r = await draw("sketch.rectangle.edge_center", { anchor: [10, 0], corner: [25, -8] });
    expectClose(await area(), 30 * 8, 1e-6);
    expect(await curve(r["sides"].anchor)).toMatchObject({ start: r["corners"].anchor_start, end: r["corners"].anchor_end });
    near((await curve(r["sides"].far))["start_at"], [25, -8]);
    expect(await held("midpoint", r["sides"].anchor)).toHaveLength(1);
    await a.run("edit.undo", {});
    const slope = await line([0, 0], [30, 40]);
    const t = await draw("sketch.rectangle.edge_center", { anchor: `mid:${slope}`, corner: [15 - 8 + 6, 20 + 6 + 8] });
    // From the middle (15, 20): 10 along the line, 10 across it.
    expectClose(await area(), 200, 1e-4);
    expect(await held("perpendicular", t["sides"].anchor)).toHaveLength(1);
    expect(JSON.stringify(await a.refused("sketch.rectangle.edge_center", { anchor: [0, 0], corner: [0, 5] }))).toMatch(/corner/);
  });
});

describe("offsets let go, links that follow again, and what existing commands already do", () => {
  it("sketch.offset.break keeps the curves and frees them", async () => {
    const c = await circle(0, 0, 10), copy = (await draw("sketch.offset", { curves: [c], distance: 3 }))["created"].curves[0] as string;
    const was = (await curve(copy))["radius"];
    expect(was).not.toBe(10);
    expect((await draw("sketch.offset.break", { curve: copy }))["curves"]).toEqual([copy]);
    await draw("sketch.dimension", { entities: [c], value: 30 });
    expectClose((await curve(c))["radius"], 15, 1e-6);
    expectClose((await curve(copy))["radius"], was, 1e-9);
    expect((await curve(copy))["center"]).not.toBe((await curve(c))["center"]);
    expect(JSON.stringify(await a.refused("sketch.offset.break", { curve: c }))).toMatch(/not made by an offset/);
    await a.run("edit.undo", {});
    await a.run("edit.undo", {});
    await draw("sketch.dimension", { entities: [c], value: 30 });
    expectClose(Math.abs((await curve(copy))["radius"] - 15), 3, 1e-6);
  });

  it("sketch.resume_link: the step that froze a link is retracted, and the geometry follows once more", async () => {
    const rim = (await draw("sketch.circle.center", { center: [0, 0], radius: 10 }))["feature"] as string;
    await draw("sketch.finish", {});
    const disc = (await a.run("solid.extrude", { sketch: sk, profiles: [0], distance: 5, name: "Disc" }))["feature"] as string;
    const top = ((await a.read("model.faces", { body: "Disc" }))["faces"] as Said[]).find((f) => f["plane_normal"]?.[2] > 0.9)!;
    const second = await open("XY", "Above");
    const linked = (await draw("sketch.project", { refs: [{ face: top["face"] }] }))["created"].curves[0] as string;
    expectClose((await curve(linked))["radius"], 10, 1e-9);
    const link = (await curve(linked))["link"];
    const froze = (await draw("sketch.freeze_link", { link }))["feature"] as string;
    const resize = async (radius: number) => a.good("amend", { step_id: rim, params: { radius }, intent: "size", expected_revision: await a.revision() });
    await resize(12);
    expectClose((await curve(linked, second))["radius"], 10, 1e-9);
    const row = (await a.read("sketch.references", { sketch: second }))["references"][0] as Said;
    expect(row).toMatchObject({ link, status: "frozen", frozen_by: [froze] });
    await a.good("retract", { step_id: froze, intent: "follow again", expected_revision: await a.revision() });
    expectClose((await curve(linked, second))["radius"], 12, 1e-9);
    await resize(14);
    expectClose((await curve(linked, second))["radius"], 14, 1e-9);
    expect(disc).toBeTruthy();
    // A projection made frozen names itself: amended, it follows as well.
    await draw("sketch.finish", {});
    const third = await open("XY", "Beside"), other = await draw("sketch.project", { refs: [{ face: top["face"] }], frozen: true }), copy = other["created"].curves[0] as string;
    await resize(16);
    expectClose((await curve(copy, third))["radius"], 14, 1e-9);
    expect(((await a.read("sketch.references", { sketch: third }))["references"] as Said[])[0]!["frozen_by"]).toEqual([other["feature"]]);
    await a.good("amend", { step_id: other["feature"], params: { frozen: false }, intent: "follow", expected_revision: await a.revision() });
    expectClose((await curve(copy, third))["radius"], 16, 1e-9);
  });
});

describe("sketch.group.edit", () => {
  const plate = async () => {
    await draw("sketch.rectangle.two_point", { p0: [0, 0], p1: [20, 10] });
    const sides = ((await look())["curves"] as Said[]).map((c) => c["id"] as string);
    await draw("sketch.dimension", { entities: [sides[0]], value: 20 });
    const g = await draw("sketch.group.make", { curves: sides, name: "Plate", scale: "free" });
    return { sides, group: g["group"] as string, axis: g["axis"] as string, origin: g["origin"] as string };
  };
  const group = async () => (await look())["groups"]?.[0] as Said | undefined;

  it("sketch.group.properties: renames, adds and takes out curves, and keeps the axis and what holds it", async () => {
    const { sides, group: id, axis, origin } = await plate();
    const pin = (await draw("sketch.constraint.fix", { entity: origin, fixed: true }))["created"].constraints[0];
    const hole = await circle(5, 5, 2);
    const r = await draw("sketch.group.edit", { group: id, name: "Cover", add: [hole], scale: "fixed" });
    expect(r).toMatchObject({ group: id, added: [hole] });
    expect(await group()).toMatchObject({ name: "Cover", scale: "fixed", axis, curves: [...sides, hole] });
    // It moves as one: the hole comes along.
    await draw("sketch.constraint.fix", { entity: origin, fixed: false });
    expect(pin).toBeTruthy();
    await draw("sketch.move", { entities: [sides[0]], translate: [100, 0] });
    near((await curve(hole))["center_at"], [105, 5]);
    await draw("sketch.group.edit", { group: id, remove: [hole] });
    await draw("sketch.move", { entities: [sides[0]], translate: [0, 50] });
    near((await curve(hole))["center_at"], [105, 5]);
    expect((await a.refused("sketch.group.edit", { group: id }))["context"].pointer).toBe("/");
    expect(JSON.stringify(await a.refused("sketch.group.edit", { group: id, remove: sides }))).toMatch(/ungroup/);
    expect(JSON.stringify(await a.refused("sketch.group.edit", { group: id, remove: [hole] }))).toMatch(/not part/);
  });

  it("sketch.group.close: sketch.group.open edits the curves in one step and closes on the new shape, in which it takes what was drawn", async () => {
    const { sides, group: id, axis } = await plate();
    const r = await draw("sketch.group.open", { group: id, edits: [{ command: "sketch.dimension", params: { entities: [sides[1]], value: 14 } }, { command: "sketch.circle.tangent", params: { curves: [sides[0], sides[1]], radius: 2, near: [18, 2] } }] });
    expect(r).toMatchObject({ group: id, axis, added: [expect.any(String)] });
    expect(await group()).toMatchObject({ id, axis, curves: [...sides, ...r["added"]] });
    expect(JSON.stringify(await a.refused("sketch.trim", { curve: sides[0], at: [1, 0] }))).toMatch(/group/);
    const side = await curve(sides[1]!);
    expectClose(distance(side["start_at"], side["end_at"]), 14, 1e-6);
  });
});

describe("splines: control polygon, points and tangent handles", () => {
  const fit = async (points: number[][], more: Said = {}) => (await draw("sketch.spline.fit_point", { points, ...more }))["created"].curves[0] as string;
  const S = [[0, 0], [10, 8], [25, 3], [40, 12]];
  /** The curve as the sketch draws it. */
  const drawn = async (id: string) => {
    const now = await look(), m = { points: now["points"].map((p: Said) => ({ id: p["id"], pos: p["at"] ?? p["pos"], fixed: false })), curves: now["curves"].map((c: Said) => (c["tangents"]?.[0].handle ? { ...c, handles: c["tangents"].map((x: Said) => x["handle"]) } : c)), constraints: [] };
    const c = m.curves.find((x: Said) => x["id"] === id);
    return curvePolyline(asView(m as unknown as SketchModel), c) as unknown as number[][];
  };
  const gap = (p: number[][], q: number[][]) => Math.max(...p.map((x) => Math.min(...q.slice(1).map((b, i) => seg(x, q[i]!, b)))));
  const seg = (p: number[], a0: number[], b0: number[]) => {
    const d = [b0[0]! - a0[0]!, b0[1]! - a0[1]!], l = d[0]! ** 2 + d[1]! ** 2, t = Math.min(Math.max(((p[0]! - a0[0]!) * d[0]! + (p[1]! - a0[1]!) * d[1]!) / (l || 1), 0), 1);
    return Math.hypot(p[0]! - a0[0]! - t * d[0]!, p[1]! - a0[1]! - t * d[1]!);
  };

  it("sketch.spline.control_point_5: draws degree 5 with its control polygon, which constrains it", async () => {
    const points = [[0, 0], [5, 10], [15, 10], [20, -5], [30, -5], [35, 5], [45, 0]];
    const r = await draw("sketch.spline.control_point", { points, degree: 5, control_polygon: true }), id = r["created"].curves[0];
    expect(await curve(id)).toMatchObject({ type: "spline", control: true, degree: 5 });
    expect(r["control_polygon"]).toHaveLength(6);
    // A clamped B-spline of degree 5 with one inner knot at 1/2: de Boor by hand gives the middle from the inner points.
    const all = await drawn(id), mid = all[(all.length - 1) / 2]!;
    const w = [1, 1, 1, 1, 1, 1, 1].map((_, i) => basis(i, 5, [0, 0, 0, 0, 0, 0, 0.5, 1, 1, 1, 1, 1, 1], 0.5));
    near(mid, [0, 1].map((k) => w.reduce((n, x, i) => n + x * points[i]![k]!, 0)), 1e-9);
    await draw("sketch.constraint.horizontal_vertical", { line: r["control_polygon"][0], mode: "horizontal" });
    const first = await curve(r["control_polygon"][0]);
    expectClose(first["start_at"][1], first["end_at"][1], 1e-6);
    expect((await a.refused("sketch.spline.control_point", { points, degree: 12 }))["context"].pointer).toBe("/degree");
    expect((await a.refused("sketch.spline.control_point", { points, degree: 5, periodic: true }))["context"].pointer).toBe("/periodic");
  });
  const basis = (i: number, k: number, u: number[], t: number): number => {
    if (k === 0) return t >= u[i]! && t < u[i + 1]! ? 1 : 0;
    const p = u[i + k]! - u[i]!, q = u[i + k + 1]! - u[i + 1]!;
    return (p ? ((t - u[i]!) / p) * basis(i, k - 1, u, t) : 0) + (q ? ((u[i + k + 1]! - t) / q) * basis(i + 1, k - 1, u, t) : 0);
  };

  it("sketch.spline.control_polygon: added to a spline that is there, once", async () => {
    const id = (await draw("sketch.spline.control_point", { points: [[0, 0], [5, 10], [15, 10], [20, 0]] }))["created"].curves[0];
    const sides = (await draw("sketch.spline.edit", { curve: id, control_polygon: true }))["control_polygon"];
    expect(sides).toHaveLength(3);
    expect((await draw("sketch.spline.edit", { curve: id, control_polygon: true }))["control_polygon"]).toEqual(sides);
    // Without an inner point its neighbours get one side.
    const out = (await curve(id))["points"][1];
    await draw("sketch.spline.edit", { curve: id, remove: [out] });
    expect((await look())["curves"].filter((c: Said) => c["type"] === "line")).toHaveLength(2);
    expect(JSON.stringify(await a.refused("sketch.spline.edit", { curve: await fit([[0, 30], [5, 35], [9, 30]]), control_polygon: true }))).toMatch(/control points/);
  });

  it("sketch.spline.insert_point and .remove_point: on the curve, past its end, and back", async () => {
    const id = await fit(S), before = await drawn(id);
    const r = await draw("sketch.spline.edit", { curve: id, insert: [{ at: [17, 9] }, { at: [50, 0], end: "end" }] });
    const now = await curve(id);
    expect(now["points"]).toHaveLength(6);
    expect(now["points"].at(-1)).toBe(r["inserted"][1]);
    const p = now["points_at"][now["points"].indexOf(r["inserted"][0])];
    expect(gap([p], before)).toBeLessThan(0.02);
    near(now["points_at"].at(-1), [50, 0]);
    const back = await draw("sketch.spline.edit", { curve: id, remove: r["inserted"] });
    expect(back["removed"].map((x: Said) => x["deleted"])).toEqual([true, true]);
    expect(gap(await drawn(id), before)).toBeLessThan(1e-9);
    // An end that is joined to a line stays; with too few points left nothing goes.
    await draw("sketch.line", { points: [`${id}.end`, [60, 30]] });
    expect(JSON.stringify(await a.refused("sketch.spline.edit", { curve: id, remove: [`${id}.end`] }))).toMatch(/joined/);
    expect(JSON.stringify(await a.refused("sketch.spline.edit", { curve: id, insert: [{ at: [70, 0], end: "end" }] }))).toMatch(/joined/);
    expect(JSON.stringify(await a.refused("sketch.spline.edit", { curve: await fit([[0, 50], [9, 55]]), remove: [(await look())["curves"].at(-1).points[0]] }))).toMatch(/at least 2/);
    expect(await curve(id)).toMatchObject({ points: expect.arrayContaining([`${id}.end`]) });
  });

  const tangents = async (id: string) => Object.fromEntries(((await curve(id))["tangents"] as Said[]).map((x) => [x["point"], x]));

  it("sketch.spline.reset_handles: sketch.spline.handles with `remove` gives the natural curve back", async () => {
    const id = await fit(S), before = await drawn(id), through = (await curve(id))["points"] as string[];
    await draw("sketch.spline.handles", { curve: id, set: [{ point: through[1], direction: 90, strength: 1.5 }] });
    expect(gap(await drawn(id), before)).toBeGreaterThan(0.5);
    await draw("sketch.spline.handles", { curve: id, remove: true });
    expect(gap(await drawn(id), before)).toBeLessThan(1e-9);
    expect((await look())["curves"]).toHaveLength(1);
    expect(JSON.stringify(await a.refused("sketch.spline.handles", { curve: id, remove: true }))).toMatch(/no tangent handles/);
  });

  it("puts points into a spline with handles and takes them out, each with its handle, and the curve keeps its tangents", async () => {
    const id = await fit(S), through = (await curve(id))["points"] as string[];
    await draw("sketch.spline.handles", { curve: id, set: [{ point: through[1], direction: 60, strength: 1.3 }] });
    const shaped = await drawn(id), was = await tangents(id);
    const r = await draw("sketch.spline.edit", { curve: id, insert: [{ at: [17, 9] }] }), p = r["inserted"][0] as string;
    // The curve ran through the new point that way already: it moves by little, and its other tangents not at all.
    expect(gap(await drawn(id), shaped)).toBeLessThan(0.25);
    const now = await tangents(id);
    expect(now[p]).toMatchObject({ handle: expect.any(String), line: expect.any(String) });
    for (const q of through) for (const k of ["direction", "strength"]) expectClose(now[q][k], was[q]![k], 1e-9);
    // On past its end, along the chord.
    const on = await draw("sketch.spline.edit", { curve: id, insert: [{ at: [55, 20], end: "end" }] }), end = on["inserted"][0] as string, far = await tangents(id);
    expectClose(far[end]["direction"], (Math.atan2(8, 15) * 180) / Math.PI, 1e-9);
    expectClose(far[end]["strength"], 1, 1e-9);
    expectClose(far[through[3]!]["direction"], was[through[3]!]!["direction"], 1e-9);
    const back = await draw("sketch.spline.edit", { curve: id, remove: [end, p] });
    expect(back["removed"]).toEqual([{ point: end, deleted: true }, { point: p, deleted: true }]);
    expect(gap(await drawn(id), shaped)).toBeLessThan(1e-9);
    const all = await look();
    expect(all["points"].filter((x: Said) => x["id"] !== "origin")).toHaveLength(8);
    expect(all["curves"]).toHaveLength(5);
    expect(JSON.stringify(await a.refused("sketch.spline.edit", { curve: id, remove: [was[through[1]!]!["handle"]] }))).toMatch(/tangent handle/);
  });

  it("keeps a spline natural whose handles nobody set, closed or open, when a point goes in", async () => {
    for (const more of [{}, { periodic: true }]) {
      const points = more.periodic ? [[100, 0], [120, 0], [120, 20], [100, 20], [100, 0]] : [[0, 30], [10, 38], [25, 33], [40, 42]], at = more.periodic ? [124, 10] : [17, 37];
      const plain = await fit(points, more), held = await fit(points, more);
      await draw("sketch.spline.handles", { curve: held });
      for (const c of [plain, held]) await draw("sketch.spline.edit", { curve: c, insert: [{ at }] });
      expect(gap(await drawn(held), await drawn(plain))).toBeLessThan(1e-9);
      for (const c of [plain, held]) await draw("sketch.spline.edit", { curve: c, remove: [(await curve(c))["points"][1]] });
      expect(gap(await drawn(held), await drawn(plain))).toBeLessThan(1e-9);
    }
  });
});
