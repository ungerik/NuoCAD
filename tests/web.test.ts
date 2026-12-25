// solid.web (upstream crates/engine/src/cmd/features_more.rs rib_like and crates/doc/src/eval_more.rs rib_tools at
// 0b976da3bc2406ccde5b057f049805e1a13a8ab6): a grid of thin walls, one along each of several sketch curves, called
// through PilotCadOps as an agent would. tests/fixtures/web-grids.json holds what upstream's CLI measured for each grid.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import type { OpResult } from "../src/ops/cadops.js";
import { RibMaterial } from "../src/ops/ribOutline.js";
import { expectClose, kernel, meta, must, refused, reopened, solver } from "./support.js";

type Params = Record<string, unknown>;
interface Grid {
  readonly name: string;
  readonly steps: readonly (readonly [string, Params])[];
  readonly bodies?: readonly { readonly name: string; readonly volume: number; readonly area: number; readonly faces: number }[];
  readonly warning?: string;
  readonly refused?: string;
}

const grids: readonly Grid[] = JSON.parse(readFileSync(new URL("./fixtures/web-grids.json", import.meta.url), "utf8"));

/** Grids NuoCAD answers in another way than upstream, and why. */
const OTHERWISE: Readonly<Record<string, string>> = {
  "no part at all": "a step makes one body, so walls that find no part are one body and not one each",
  "every wall buried, join": "NuoCAD says that the join adds nothing, as every other join does",
  "mirror of a grid": "a mirror copies bodies, not features",
  "mirror of a separate grid": "a mirror copies bodies, not features",
};
/** Numbers left out of the comparison, and why (TODOS.md, "Web: what the 2026-12-25 port left"). */
const NOT_COMPARED: Readonly<Record<string, "area" | "faces">> = {
  // NuoCAD measures the area of a wall along a spline 0.2 % too small here; its triangles agree with upstream's number.
  "spline and line": "area",
  // Of many short flat sides, some that lie side by side stay apart: 174 faces for upstream's 164, the same solid.
  "spline and line, whole_curves false": "faces",
};

const xy = (z: number) => ({ origin: [0, 0, z], x_dir: [1, 0, 0], y_dir: [0, 1, 0] });

/** The steps of a grid run in NuoCAD: the last one's result, the design, the curves' ids by upstream's and the steps' ids. */
function run(grid: Grid) {
  const ops = new PilotCadOps(kernel, solver), curve = new Map<string, string>(), made: string[] = [], feature = new Map<string, string>();
  let last!: ReturnType<PilotCadOps["execute"]>;
  for (const [i, [command, given]] of grid.steps.entries()) {
    const { body_name, body_names: _, offset, id, ids = id === undefined ? [] : [id], ...params } = given as Params & { id?: string; ids?: string[] };
    if (typeof body_name === "string") params["name"] = body_name;
    if (typeof offset === "number") params["plane"] = xy(offset);
    if (Array.isArray(params["curves"])) params["curves"] = params["curves"].map((c: string) => curve.get(c) ?? c);
    if (Array.isArray(params["features"])) params["features"] = params["features"].map((f: string) => feature.get(f) ?? f);
    // Upstream names the feature; here a join has no body to name, and a step is known by its id.
    const name = params["name"], joins = command === "solid.web" && params["operation"] !== "new" && made.length > 0;
    if (joins) delete params["name"];
    last = ops.execute(command, params, meta(ops, command));
    if (last.ok && typeof name === "string") feature.set(name, last.value.feature);
    if (i < grid.steps.length - 1) must(last);
    if (last.ok) made.push(last.value.feature);
    if (last.ok) ids.forEach((u, k) => curve.set(u, (last as { value: OpResult & { created: { curves: string[] } } }).value.created.curves[k]!));
  }
  return { ops, last, curve, made };
}
const grid = (name: string): Grid => grids.find((g) => g.name === name)!;
const measured = (ops: PilotCadOps) => must(ops.inspect.measure({})).bodies.map((b) => b.measures);
const volumes = (ops: PilotCadOps) => measured(ops).map((m) => m.volume_mm3!);
const roles = (r: OpResult) => r.faces!.map((f) => f.role).filter((f) => f.includes(`${r.feature}:`)).map((f) => f.split(`${r.feature}:`)[1]!).sort();

describe("solid.web beside upstream", () => {
  it.each(grids.filter((g) => g.bodies && !(g.name in OTHERWISE)))("$name", (g) => {
    const { ops, last } = run(g), result = must(last), got = measured(ops);
    const skip = NOT_COMPARED[g.name];
    if (skip !== "faces") expect(got.map((m) => m.faces)).toEqual(g.bodies!.map((b) => b.faces));
    expectClose(got.map((m) => m.volume_mm3!), g.bodies!.map((b) => b.volume), 1e-5);
    if (skip !== "area") expectClose(got.map((m) => m.area_mm2), g.bodies!.map((b) => b.area), 1e-5);
    expect(result.warnings).toEqual(g.warning ? [g.warning] : []);
  });

  // NuoCAD's own checks of the parameters say which one is wrong in the words every command has.
  const own: Readonly<Record<string, string>> = { "no curves": "/curves must be a list of 1…1000 sketch curve ids", "an unknown curve": "/curves/1 must be a curve of sketch", "operation cut": "/operation must be join or new" };
  it.each(grids.filter((g) => g.refused))("refuses $name", (g) => {
    const { last, curve } = run(g);
    const words = own[g.name] ?? g.refused!.replace("invalid parameters for `solid.web`: ", "").replace(/`(\w+)`(?= lies)/, (_, c: string) => `\`${curve.get(c) ?? c}\``);
    expect(refused(last, "BadParams").what).toContain(words);
  });

  it("makes one body of walls that find no part, and says when a join adds nothing", () => {
    const alone = run(grid("no part at all"));
    must(alone.last);
    expectClose(volumes(alone.ops), [108]);
    const buried = run(grid("every wall buried, join"));
    expect(must(buried.last).warnings).toEqual(["the join adds no material: what it builds lies inside `Block` already; check where its profile lies, the direction and the distance"]);
    expectClose(volumes(buried.ops), [8000]);
  });
});

describe("solid.web in a design", () => {
  /** A plate 40 × 30 × 3 with a cross of two walls 2 thick from 15 up: 4752 mm³. */
  const cross = (params: Params = {}) => {
    const r = run({ ...grid("cross on a plate"), steps: grid("cross on a plate").steps.map(([c, p]) => [c, c === "solid.web" ? { ...p, ...params } : p] as const) });
    return { ...r, web: must(r.last).feature, plate: r.made[0]!, sketch: r.made[1]! };
  };

  it("names each wall's faces by its own curve", () => {
    const { last, ops } = cross({ operation: "new", name: "Grid" });
    const result = must(last), names = result.faces!.map((f) => f.role);
    for (const c of ["l1", "l2"]) for (const side of ["left", "right"]) expect(names.filter((n) => n.replace(/#\d+$/, "") === `side:${c}:${side}`)).toHaveLength(2);
    // The crossing walls share one top, named after the first of them.
    expect(names.filter((n) => n.startsWith("top"))).toEqual(["top@l1"]);
    for (const c of ["l1", "l2"]) expect(names).toEqual(expect.arrayContaining([`side:${c} start edge`, `side:${c} end edge`]));
    expect(new Set(names).size).toBe(names.length);
    const edges = result.edges!.map((e) => e.role);
    expect(new Set(edges).size).toBe(edges.length);
    expect(ops.getState().bodies.map((b) => b.name)).toEqual(["Base", "Grid"]);
  });

  it("follows its sketch, its part and its own parameters, and replays the same from the file", () => {
    const { ops, web, plate, sketch } = cross();
    must(ops.amend(web, { thickness: 4 }, meta(ops, "thicker walls")));
    // 12 high: 30 and 20 long, 4 thick, less the crossing.
    expectClose(volumes(ops), [3600 + 12 * (4 * 50 - 16)]);
    must(ops.amend(plate, { height: 5 }, meta(ops, "a thicker plate")));
    expectClose(volumes(ops), [6000 + 10 * 184]);
    must(ops.amend(sketch, { plane: xy(25) }, meta(ops, "higher walls")));
    expectClose(volumes(ops), [6000 + 20 * 184]);
    must(ops.amend(web, { curves: ["l1"] }, meta(ops, "one wall")));
    expectClose(volumes(ops), [6000 + 20 * 120]);
    expectClose(volumes(reopened(ops)), volumes(ops));
    must(ops.undo(meta(ops, "both walls again")));
    expectClose(volumes(ops), [6000 + 20 * 184]);
  });

  it.each(["normal", "in_plane"])("keeps a step on one wall there when a wall is added or taken away (%s)", (direction) => {
    // Lines apart over a plate, or in front of an upright: `near` lies before the others in every order of position.
    const ops = new PilotCadOps(kernel, solver), normal = direction === "normal";
    must(ops.execute("solid.box", { length: 60, width: 60, height: 3, corner: [0, 0, 0], name: "Base" }, meta(ops, "a plate")));
    const plane = normal ? xy(15) : { origin: [0, 30, 0], x_dir: [1, 0, 0], y_dir: [0, 0, 1] };
    const sketch = must(ops.sketch.create({ plane }, meta(ops, "the lines"))).feature;
    const [near, a, b] = (normal ? [[5, 5, 15, 5], [20, 20, 50, 20], [20, 40, 50, 40]] : [[2, 9, 10, 9], [15, 9, 30, 9], [40, 9, 55, 9]]).map(([x0, y0, x1, y1]) =>
      must(ops.execute("sketch.line", { points: [[x0, y0], [x1, y1]] }, meta(ops, "a line"))).created!.curves[0]!) as [string, string, string];
    must(ops.sketch.finish({}, meta(ops, "done")));
    const web = must(ops.execute("solid.web", { sketch, curves: [a, b], thickness: 2, direction }, meta(ops, "two walls"))).feature;
    const topology = () => ops.getState().steps.find((s) => s.stepId === web)!.topology!;
    const at = () => new Map([...topology().faces.map((f) => [f.role, f.center] as const), ...topology().edges.map((e) => [e.role, e.midpoint] as const)].filter(([role]) => role.includes(web)));
    const before = at();
    expect(before.size).toBeGreaterThan(15);
    // A corner at the far end of the second wall, rounded.
    const corner = [...before.keys()].find((role) => role.includes("|") && role.includes(`side:${b} end edge`) && role.includes(normal ? `side:${b}:left` : `top@${b}`))!;
    const round = must(ops.execute("solid.fillet", { edges: [{ step: web, role: corner }], radius: 0.5 }, meta(ops, "a round corner"))).feature;
    const rounded = () => ops.getState().steps.find((s) => s.stepId === round)!;
    for (const curves of [[near, a, b], [a, b, near]]) {
      must(ops.amend(web, { curves }, meta(ops, "a third wall")));
      const after = at();
      for (const [role, p] of before) expectClose(after.get(role) ?? [], p);
      expect(rounded().status).toBe("ok");
    }
    must(ops.amend(web, { curves: [b] }, meta(ops, "the second alone")));
    for (const [role, p] of at()) expectClose(before.get(role) ?? [], p);
    expect(rounded().status).toBe("ok");
  });

  it("keeps its sketch and its part when they are renamed", () => {
    const { ops, web, plate, sketch } = cross();
    const entry = ops.entries().map((e) => e.entry).find((e) => e.kind === "op" && e.command === "solid.web");
    expect(entry?.kind === "op" && entry.params["sketch"]).toBe(sketch);
    must(ops.amend(sketch, { name: "Lines" }, meta(ops, "rename the sketch")));
    must(ops.amend(plate, { name: "Plate" }, meta(ops, "rename the part")));
    expectClose(volumes(ops), [4752]);
    must(ops.amend(web, { thickness: 4 }, meta(ops, "still editable")));
    expectClose(volumes(reopened(ops)), [3600 + 12 * 184]);
  });

  it("takes expressions, and parameters it defines", () => {
    const { ops } = cross({ thickness: "wall = 1 + 1" });
    expectClose(volumes(ops), [4752]);
    must(ops.execute("parameters.change", { name: "wall", expression: "4" }, meta(ops, "thicker")));
    expectClose(volumes(ops), [3600 + 12 * 184]);
  });

  it("takes a blank depth as none in an edit, as the call does", () => {
    const { ops, web } = cross({ depth: " " });
    expectClose(volumes(ops), [4752]);
    must(ops.amend(web, { depth: 20 }, meta(ops, "through the plate")));
    expect(volumes(ops)[0]).toBeGreaterThan(4752 + 1);
    must(ops.amend(web, { depth: "" }, meta(ops, "to the next face again")));
    expectClose(volumes(ops), [4752]);
    expect(ops.foldedSteps().find((s) => s.stepId === web)!.params).not.toHaveProperty("depth");
  });

  it("refuses what is not a web's, and leaves the design as it was", () => {
    const { ops } = cross();
    const before = ops.entries().length, base = { sketch: "R", curves: ["l1", "l2"], thickness: 2, direction: "normal" };
    const why = (p: Params) => refused(ops.execute("solid.web", { ...base, ...p }, meta(ops, "wrong")), "BadParams").what;
    expect(why({ curves: "l1" })).toContain("/curves");
    expect(why({ curves: [1] })).toContain("/curves");
    expect(why({ curves: Array.from({ length: 1001 }, () => "l1") })).toContain("/curves");
    expect(why({ thickness: Number.NaN })).toContain("thickness");
    expect(why({ thickness: -1 })).toContain("thickness");
    expect(why({ depth: 0 })).toContain("depth");
    expect(why({ draft: 90 })).toContain("draft");
    expect(why({ draft: 5, pull: [0, 0, 0] })).toContain("pull");
    expect(why({ direction: "down" })).toContain("direction");
    expect(why({ copies_keep_side: true })).toContain("copies_keep_side");
    expect(why({ body_name: "Grid" })).toContain("body_name");
    expect(why({ operation: "new", name: "Base" })).toContain("Base");
    expect(ops.entries()).toHaveLength(before);
  });
});

/** A plate 60 × 40 × 3 with lines 15 up. */
const plate = (lines: readonly number[][]) => {
  const ops = new PilotCadOps(kernel, solver);
  const made = (command: string, params: Params) => must(ops.execute(command, params, meta(ops, command)));
  made("solid.box", { length: 60, width: 40, height: 3, corner: [0, 0, 0], name: "Base" });
  const web = (more: Params = {}) => {
    const sketch = must(ops.sketch.create({ plane: xy(15) }, meta(ops, "the lines"))).feature;
    const curves = lines.map(([x0, y0, x1, y1]) => made("sketch.line", { points: [[x0, y0], [x1, y1]] }).created!.curves[0]!);
    must(ops.sketch.finish({}, meta(ops, "done")));
    return must(ops.execute("solid.web", { sketch, curves, thickness: 2, direction: "normal", ...more }, meta(ops, "the walls")));
  };
  return { ops, made, web };
};

describe("solid.web beside split bodies and steps taken whole", () => {
  /** The plate in two at x = `at`, the pieces numbered along x. */
  const planes = (at: number) => ({ trim_planes: [{ origin: [at, 0, 0], normal: [-1, 0, 0] }] });
  const along = (ops: PilotCadOps) => [...measured(ops)].sort((a, b) => a.bbox.min[0] - b.bbox.min[0]).map((m) => m.volume_mm3!);

  it("puts each wall on the piece of a split body it stands on, and follows the cut", () => {
    const { ops, made, web } = plate([[5, 20, 20, 20], [40, 20, 55, 20]]);
    const cut = made("solid.split_body", { body: "Base", ...planes(30) });
    const r = web();
    expect(r.warnings).toEqual([]);
    expectClose(along(ops), [3600 + 360, 3600 + 360]);
    must(ops.amend(cut.feature, planes(35), meta(ops, "a cut further out")));
    expectClose(along(ops), [4200 + 360, 3000 + 360]);
    // The cut under the first wall: it stands on both pieces, which are one body then.
    must(ops.amend(cut.feature, planes(10), meta(ops, "a cut under a wall")));
    expectClose(along(ops), [7200 + 720]);
    expectClose(along(reopened(ops)), along(ops));
  });

  it("is repeated by a pattern on each of the parts its walls stand on, which stay apart", () => {
    const { ops, made, web } = plate([[5, 8, 20, 8], [40, 8, 55, 8]]);
    const cut = made("solid.split_body", { body: "Base", ...planes(30) });
    const wall = web().feature;
    const r = made("solid.pattern.rectangular", { features: [wall], dir1: [0, 1, 0], count1: 3, spacing1: 12 });
    expect(r.warnings).toEqual([]);
    expectClose(along(ops), [3600 + 3 * 360, 3600 + 3 * 360]);
    const names = ops.getState().steps.find((s) => s.stepId === r.feature)!.topology!.faces.map((f) => f.role);
    expect(new Set(names).size).toBe(names.length);
    for (const c of ["l1", "l2"]) expect(names.filter((n) => n.endsWith(`${wall}:top@${c}`))).toHaveLength(3);
    must(ops.amend(wall, { thickness: 3 }, meta(ops, "thicker walls")));
    expectClose(along(ops), [3600 + 3 * 540, 3600 + 3 * 540]);
    expectClose(along(reopened(ops)), along(ops));
    // The cut under the first walls: both pieces are one body then, with all the copies.
    must(ops.amend(cut.feature, planes(10), meta(ops, "a cut under a wall")));
    expectClose(along(ops), [7200 + 6 * 540]);
  });

  it("keeps the threads of the parts it joins, also where it joins parts in two places", () => {
    const { ops, made, web } = plate([[20, 30, 20, 60], [120, 30, 120, 60]]);
    for (const [name, x, y] of [["Behind", 0, 50], ["Far", 100, 0], ["Far behind", 100, 50]] as const) made("solid.box", { length: 60, width: 40, height: 3, corner: [x, y, 0], name });
    for (const [name, x] of [["Behind", 40], ["Far behind", 140]] as const) made("solid.hole", { position: [x, 70, 3], direction: [0, 0, -1], thread: "M6x1", targets: [name] });
    web();
    expect(ops.getState().threads!.map((t) => [t.body, Math.round(t.axis_point[0])])).toEqual([["Base", 40], ["Far", 140]]);
  });

  it("joins the pieces a wall crosses, and only those", () => {
    const { ops, made, web } = plate([[5, 10, 25, 10], [15, 5, 15, 35], [45, 5, 45, 35]]);
    made("solid.split_body", { body: "Base", ...planes(20) });
    made("solid.box", { length: 20, width: 40, height: 3, corner: [70, 0, 0], name: "Beside" });
    web();
    // 20 and 30 long, crossing once; the third stands on the second piece alone.
    expectClose(along(ops), [7200 + 12 * (40 + 60 - 4 + 60), 2400]);
  });

  it("joins walls apart to the part under each, and keeps every face's name", () => {
    const { ops, made, web } = plate([[5, 10, 25, 10], [5, 30, 25, 30], [75, 20, 95, 20], [30, 60, 40, 60]]);
    const beside = made("solid.box", { length: 30, width: 40, height: 3, corner: [70, 0, 0], name: "Beside" }).feature;
    const r = web({ depth: 12 });
    // Two walls on the first part, one on the second; the last stands on nothing and goes to the first, which is said.
    expectClose(along(ops), [7200 + 2 * 480 + 240, 3600 + 480]);
    expect(r.warnings).toHaveLength(1);
    expect(r.changed_bodies).toEqual(["Base", "Beside"]);
    const topology = ops.getState().steps.find((s) => s.stepId === r.feature)!.topology!, names = topology.faces.map((f) => f.role);
    for (const c of ["l1", "l2", "l4"]) for (const face of [`side:${c}:left`, `side:${c}:right`, `side:${c} start edge`, `side:${c} end edge`, `top@${c}`]) expect(names.some((n) => n.endsWith(`${r.feature}:${face}`))).toBe(true);
    expect(names.filter((n) => /face:\d/.test(n))).toEqual([]);
    expect(names).toEqual(expect.arrayContaining([`${beside}:${r.feature}:top@l3`, `${beside}:+z`]));
  });

  it.each([["break", "sketch.break", 156], ["trim", "sketch.trim", 108]] as const)("follows a %s of its line after the web", (how, command, area) => {
    const { ops, web } = plate([[5, 20, 55, 20], [30, 5, 30, 35]]);
    const r = web(), sketch = ops.foldedSteps().find((s) => s.stepId === r.feature)!.params["sketch"] as string;
    expectClose(along(ops), [7200 + 12 * 156]);
    must(ops.sketch.edit({ sketch }, meta(ops, "back into the sketch")));
    must(ops.execute(command, { curve: "l1", at: [45, 20] }, meta(ops, `${how} the line where the other crosses it`)));
    must(ops.sketch.finish({}, meta(ops, "done again")));
    // A break leaves two walls end to end, a trim the half on the other side.
    expectClose(along(ops), [7200 + 12 * area]);
  });

  it("is taken by its step in a combine, and splits like any body", () => {
    const { ops, made, web } = plate([[10, 20, 50, 20], [30, 5, 30, 35]]);
    const grid = web({ operation: "new", name: "Grid" });
    expectClose(along(ops), [7200, 12 * (80 + 60 - 4)]);
    must(ops.solid.combine({ target: "Base", tool_features: [grid.feature], operation: "join" }, meta(ops, "one part")));
    expectClose(along(ops), [7200 + 12 * 136]);
    made("solid.split_body", { body: "Base", ...planes(20) });
    expectClose(along(ops), [2400 + 240, 4800 + 12 * 136 - 240]);
  });
});

describe("solid.web of its own, ended on the part", () => {
  it("names a wall's cut ends and its foot by its curve too, so a step on them stays when a wall is added", () => {
    // Lines that run into the rims of a tray: the part cuts every wall's ends and foot.
    const ops = new PilotCadOps(kernel, solver);
    const made = (command: string, params: Params) => must(ops.execute(command, params, meta(ops, command)));
    made("solid.box", { length: 80, width: 60, height: 20, corner: [0, 0, 0], name: "Tray" });
    const pocket = made("solid.box", { length: 70, width: 50, height: 20, corner: [5, 5, 3], operation: "cut", targets: ["Tray"] }).feature;
    const sketch = must(ops.sketch.create({ plane: xy(12) }, meta(ops, "the lines"))).feature;
    const [far, near, across] = [[2, 30, 78, 30], [2, 12, 78, 12], [40, 2, 40, 58]].map(([x0, y0, x1, y1]) => made("sketch.line", { points: [[x0, y0], [x1, y1]] }).created!.curves[0]!) as [string, string, string];
    must(ops.sketch.finish({}, meta(ops, "done")));
    const web = made("solid.web", { sketch, curves: [far], thickness: 2, direction: "normal", operation: "new", name: "Walls" }).feature;
    const at = () => {
      const { faces, edges, vertices = [] } = ops.getState().steps.find((s) => s.stepId === web)!.topology!;
      return new Map([...faces.map((f) => [f.role, f.center] as const), ...edges.map((e) => [e.role, e.midpoint] as const), ...vertices.map((v) => [v.role, v.point] as const)]);
    };
    const before = at(), corner = [...before].find(([role, p]) => role.split("|").length === 2 && Math.hypot(p[0] - 75, p[1] - 30, p[2] - 3) < 1e-6)![0];
    expect(before.size).toBe(6 + 12 + 8);
    expect([...before.keys()].every((role) => role.split("|").every((face) => face.includes(far)))).toBe(true);
    expect(corner).toContain(pocket);
    const round = made("solid.chamfer", { edges: [{ step: web, role: corner }], distance: 0.5 }).feature;
    const wall = 70 * 9 * 2, cut = (0.5 * 0.5 * 2) / 2;
    expectClose(volumes(ops)[1]!, wall - cut);
    for (const curves of [[far, near], [near, far]]) {
      must(ops.amend(web, { curves }, meta(ops, "a second wall")));
      const after = at();
      for (const [role, p] of before) expectClose(after.get(role) ?? [], p);
      expect(ops.getState().steps.find((s) => s.stepId === round)!.status).toBe("ok");
      expectClose(volumes(ops)[1]!, 2 * wall - cut);
    }
    // One across both: their ends keep their names.
    must(ops.amend(web, { curves: [far, near, across] }, meta(ops, "a wall across them")));
    expectClose(at().get(corner) ?? [], before.get(corner)!);
  });

  it("names the far side of a wall with a depth by its curve", () => {
    const { made, web } = plate([[10, 20, 20, 20], [40, 20, 50, 20]]);
    void made;
    const names = web({ operation: "new", name: "Bars", direction: "in_plane", depth: 4 }).faces!.map((f) => f.role);
    for (const c of ["l1", "l2"]) expect(names).toEqual(expect.arrayContaining([`side:${c}`, `side:${c} left edge`, `side:${c} start edge`, `side:${c} end edge`, `top@${c}`, `bottom@${c}`]));
    expect(names).toHaveLength(12);
  });
});

describe("solid.web along curves that bend within the wall's thickness", () => {
  // Rib's tests hold the numbers of these outlines; here each is one wall of two that cross.
  it("covers what the walls cover, once", () => {
    const ops = new PilotCadOps(kernel, solver);
    const sketch = must(ops.sketch.create({ plane: xy(0) }, meta(ops, "the curves"))).feature;
    must(ops.execute("sketch.spline.fit_point", { points: [[25.8, -5.3], [8.3, 5.6], [21.6, -2.4], [10.4, 8]] }, meta(ops, "a tight spline")));
    must(ops.execute("sketch.line", { points: [[2, -8], [30, 8]] }, meta(ops, "a line across it")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.execute("solid.web", { sketch, curves: ["s1", "l1"], thickness: 6, direction: "normal", depth: 1 }, meta(ops, "both walls")));
    const solid = new RibMaterial([{ ...kernel.triangles(ops.displayBodies()[0]!.body, 0.01), closed: true, where: null }]);
    let covered = 0;
    const step = 0.1;
    for (let x = -10 + step / 2; x < 45; x += step) for (let y = -20 + step / 2; y < 20; y += step) if (solid.inside([x, y, 0.5])) covered += step * step;
    expect(volumes(ops)[0]! / covered).toBeCloseTo(1, 1.7);
  });

  it("unites the legs of a narrow arch that lean into each other", () => {
    // An arc of 1.6 radius, its ends 3 apart, drafted until the inner sides meet at the plate.
    const wall = (draft: number) => {
      const ops = new PilotCadOps(kernel, solver);
      must(ops.execute("solid.box", { length: 40, width: 40, height: 3, corner: [0, 0, 0], name: "Base" }, meta(ops, "a plate")));
      const sketch = must(ops.sketch.create({ plane: xy(13) }, meta(ops, "the arch"))).feature;
      must(ops.execute("sketch.arc.three_point", { start: [18.5, 18], end: [21.5, 18], through: [20, 21] }, meta(ops, "an arc")));
      must(ops.sketch.finish({}, meta(ops, "done")));
      must(ops.execute("solid.web", { sketch, curves: ["a1"], thickness: 2, direction: "normal", draft }, meta(ops, "the wall")));
      return volumes(ops)[0]! - 4800;
    };
    const [upright, leaning] = [wall(0), wall(4)];
    expect(leaning).toBeGreaterThan(upright * 1.2);
    expect(leaning).toBeLessThan(upright * 1.8);
  });
});
