// What each kind of solidcraft feature becomes (src/solidcraftImport/features.ts, context.ts, picks.ts), against the bodies
// solidcraft itself makes: the expected numbers are those its command-line program measures at 0b976da3. workshop.sc is a
// file it wrote (tests/fixtures/solidcraft/README.md); the other designs are documents written here in its format.

import fs from "node:fs";
import path from "node:path";
import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { builtDesign } from "../src/ops/cadops.js";
import { MAX_TOLD } from "../src/solidcraftImport/report.js";
import { sha256Bytes } from "../src/util/sha256.js";
import { kernel } from "./support.js";
import { box, converted, documentOf, extrude, outlines, square, XY, type Json } from "./solidcraft-support.js";

const FIXTURES = path.resolve(import.meta.dirname, "fixtures");
const read = (f: string) => new Uint8Array(fs.readFileSync(path.join(FIXTURES, f)));
const PLATE = box(1, "P", [-5, -5, 0], [10, 10, 10]);
/** A square of 2 mm around the origin, 4 mm up the plate. */
const AT_4 = { type: "offset", base: XY, distance: "4" };
const why = (r: { left_out: readonly { why: string }[] }) => r.left_out.map((x) => x.why);
const what = (r: { changed: readonly { what: string }[] }) => r.changed.map((x) => x.what);

describe("a cut corner", () => {
  it("comes over as solid.vertex_chamfer, by one distance or three", async () => {
    const cut = (id: number, at: number[], over: Json): Json => ({ id, type: "vertex_chamfer", name: `Cut${id}`, vertices: [at], suppressed: false, ...over });
    const { report, volumes, steps } = await converted(documentOf([PLATE, cut(2, [5, 5, 10], { distance: "3" }), cut(3, [-5, -5, 10], { distance: "2", distance2: "3", distance3: "4" })]));
    expect([report.left_out, report.converted]).toEqual([[], 3]);
    expect(steps("solid.vertex_chamfer")).toHaveLength(2);
    expect(volumes["P"]).toBeCloseTo(1000 - 27 / 6 - 24 / 6, 9);
    expect(why((await converted(documentOf([PLATE, cut(2, [0, 0, 5], { distance: "3" })]))).report)).toEqual([expect.stringContaining("corner")]);
  });
});

describe("a design with a feature of most kinds", () => {
  it("comes out with solidcraft's volumes and areas", async () => {
    const { ops, report, measures } = await converted(read("solidcraft/workshop.sc"));
    // [volume, area] as solidcraft measures them; a surface has no volume.
    const theirs: Record<string, readonly [number | null, number]> = {
      Ring: [678.5840131753955, 815.6813487046278], Funnel: [1213.6097850568706, 712.2923301930988], Rod: [251.32741228718345, 276.4601535159018], Plate: [11332.41156111217, 4381.703507411161],
      Bolt: [1005.3096491487333, 603.1857894892402], Peg: [96, 128], "Peg (2)": [96, 128], "Peg (3)": [96, 128], "Peg (4)": [96, 128], Wedge: [195.7079632679489, 203.9911485751285], "Wedge (2)": [195.7079632679493, 203.99114857512848],
      Log: [1800, 920], "Log (1)": [1200, 680], Tub: [1952, 2112], Ball: [523.598775598299, 314.1592653589794], Tyre: [631.654681669719, 631.654681669719], Spring: [355.3057584392177, 720.0313213049521],
      Fence: [null, 273.1370849898476], Wall: [276.4507934888331, 638.0142853498733], Glass: [null, 200], Cover: [null, 200], Beam: [500, 450],
    };
    expect(report.left_out).toEqual([]);
    expect(report.converted).toBe(report.features);
    expect(Object.keys(measures).sort()).toEqual(Object.keys(theirs).sort());
    for (const [name, [volume, area]] of Object.entries(theirs)) {
      // A loft between unlike outlines is each kernel's own surface.
      const part = name === "Funnel" ? 2e-3 : 1e-6 + 1e-5;
      if (volume === null) expect(measures[name]!.volume_mm3, name).toBeNull();
      else expect(Math.abs(measures[name]!.volume_mm3! / volume - 1), name).toBeLessThan(part);
      expect(Math.abs(measures[name]!.area_mm2 / area - 1), name).toBeLessThan(part);
    }

    const state = ops.getState();
    expect(state.steps.map((s) => s.command)).toEqual(expect.arrayContaining(["construct.axis.through_cylinder", "construct.plane.at_angle", "construct.point.vertex", "construct.plane.midplane", "sketch.project", "sketch.line3d", "occurrence.copy", "appearance.assign", "material.create", "material.assign", "document.metadata.set"]));
    // Nothing else came out different: the joints of its two 3D lines are what NuoCAD keeps no constraint for.
    expect(report.changed).toEqual([{ feature: "Route", what: "its wire constraints are left out" }]);
  });
});

describe("where an extrude runs", () => {
  /** An extent, and the levels its body runs between in solidcraft, from a sketch at 0. */
  const LEVELS: readonly (readonly [extent: Json, low: number, high: number, format?: number])[] = [
    [{ distance: "5" }, 0, 5],
    [{ distance: "5", direction: "negative" }, -5, 0],
    [{ distance: "-5" }, -5, 0],
    [{ distance: "5", direction: "symmetric", convention: "total_distance" }, -2.5, 2.5],
    [{ distance: "5", direction: "symmetric" }, -5, 5],
    [{ distance: "5", start_offset: "3" }, 3, 8],
    [{ distance: "5", direction: "negative", start_offset: "3" }, -2, 3],
    [{ distance: "2", direction: "negative", start_offset: "3" }, 1, 3],
    [{ distance: "3", direction: "negative", start_offset: "3" }, 0, 3],
    [{ distance: "5", direction: "symmetric", convention: "total_distance", start_offset: "4" }, 1.5, 6.5],
    [{ distance: "5", distance2: "2" }, -2, 5],
    [{ distance: "5", direction: "negative", distance2: "2" }, -5, 2],
    [{ distance: "-5", distance2: "2" }, -5, -2],
    [{ distance: "-5", distance2: "2", second_follows_first: true }, -5, 2],
    [{ distance: "5", distance2: "-2" }, 2, 5],
    [{ distance: "5", distance2: "2", start_offset: "3" }, 1, 8],
    [{ distance: "1", distance2: "7", start_offset: "-3" }, -10, -2],
    [{ distance: "5", distance2: "0" }, 0, 5],
    // Without a second distance the settings of a second side say nothing.
    [{ distance: "5", through_all2: true }, 0, 5],
    // Files from before a format whose rule changed keep the old one.
    [{ distance: "-5", distance2: "2" }, -5, 2, 50],
    [{ distance: "5", direction: "negative", distance2: "2" }, -2, 5, 27],
  ];
  it("is where solidcraft has it", async () => {
    for (const format of [102, 50, 27]) {
      const rows = LEVELS.filter((l) => (l[3] ?? 102) === format);
      const { report, measures } = await converted(documentOf(rows.flatMap(([extent], i) => [outlines(2 * i + 1, XY, square(10 * i, 0, 2)), extrude(2 * i + 2, 2 * i + 1, extent, `B${i}`)]), { format: `solidcraft/${format}` }));
      expect(report).toMatchObject({ left_out: [], changed: [] });
      rows.forEach(([extent, low, high], i) => {
        const { min, max } = measures[`B${i}`]!.bbox;
        expect([min[2], max[2]], JSON.stringify([format, extent])).toEqual([expect.closeTo(low, 6), expect.closeTo(high, 6)]);
      });
    }
  });

  /** A cut from 4 mm up a plate of 10 mm, and what solidcraft leaves of its 1000 mm³. */
  const CUTS: readonly (readonly [extent: Json, volume: number])[] = [
    [{ through_all: true }, 976],
    [{ through_all: true, direction: "negative" }, 984],
    // The distance kept beside Through All says the side by its sign, but where the file says it is by Direction.
    [{ through_all: true, distance: "-3" }, 984],
    [{ through_all: true, distance: "-3", through_all_by_direction: true }, 976],
    [{ through_all: true, direction: "symmetric" }, 960],
    [{ through_all: true, direction: "symmetric", start_offset: "2" }, 960],
    [{ through_all: true, distance2: "2" }, 968],
    [{ distance: "2", distance2: "1", through_all2: true }, 976],
    [{ distance: "2", distance2: "1", through_all2: true, start_offset: "1" }, 972],
    [{ distance: "1", to: [0, 0, 0] }, 984],
    [{ distance: "1", to: [0, 0, 10], to_offset: "-1", distance2: "2" }, 972],
  ];
  it("cuts what solidcraft cuts", async () => {
    for (const [extent, volume] of CUTS) {
      const { report, volumes } = await converted(documentOf([PLATE, outlines(2, AT_4, square(-1, -1, 2)), extrude(3, 2, extent, "", { operation: "cut", targets: ["P"], body_names: [] })]));
      expect(report.left_out, JSON.stringify(extent)).toEqual([]);
      expect(volumes["P"], JSON.stringify(extent)).toBeCloseTo(volume, 6);
    }
  });

  it("is left out where NuoCAD cannot run so, never built another way", async () => {
    for (const [extent, words] of [
      [{ distance: "5", from: [0, 0, 10] }, "start an extrude at an object"],
      [{ distance: "5", to_next: true }, "at the next body"],
      [{ distance: "5", distance2: "1", to2: [0, 0, 0] }, "both sides of an extrude to an object"],
      [{ distance: "5", start_offset: "1", taper: "3" }, "taper an extrude that starts away"],
      [{ through_all: true, start_offset: "1" }, "through all from away from its sketch"],
      [{ distance: "5", direction: "symmetric", start_offset: "1", symmetric_offset: true }, "with a gap between"],
      [{ distance: "0" }, "distance is zero"],
    ] as const) {
      const { report, volumes } = await converted(documentOf([PLATE, outlines(2, AT_4, square(-1, -1, 2)), extrude(3, 2, extent, "N")]));
      expect(why(report), JSON.stringify(extent)).toEqual([expect.stringContaining(words)]);
      expect(Object.keys(volumes)).toEqual(["P"]);
    }
  });

  it("says that a join Through All ends at the bodies where solidcraft runs past them", async () => {
    const join = (extent: Json) => converted(documentOf([PLATE, outlines(2, AT_4, square(-1, -1, 2)), extrude(3, 2, { through_all: true, ...extent }, "", { operation: "join", targets: ["P"], body_names: [] })]));
    expect(what((await join({})).report)).toEqual([expect.stringContaining("a little past the bodies")]);
    expect((await join({ through_all_to_corner: true })).report.changed).toEqual([]);
  });

  it("refuses a surface that ends at an object or the next body, and extrudes one by a distance", async () => {
    const surface = (over: Json) => converted(documentOf([outlines(1, XY, square(0, 0, 2)), { id: 2, type: "surface_extrude", name: "Wall", sketch: 1, curves: ["l0"], extent: { distance: "3", direction: "negative" }, body_names: ["S"], ...over }]));
    expect((await surface({})).measures["S"]!.bbox.min[2]).toBeCloseTo(-3, 9);
    expect((await surface({ extent: { distance: "3", distance2: "1", taper: "0", taper2: "0", direction: "positive" } })).report.left_out[0]!.why, "a second taper of nothing is none").toContain("two ways by different distances");
    expect((await surface({ extent: { distance: "3", distance2: "0", taper: "0", taper2: "0" } })).report.left_out).toEqual([]);
    expect(why((await surface({ to_next: true })).report)).toEqual([expect.stringContaining("next body")]);
    expect(why((await surface({ extent: { distance: "3", direction: "positive", to: [0, 0, 5] } })).report)).toEqual([expect.stringContaining("to an object")]);
  });
});

describe("a surface match on a sheet of two faces", () => {
  it("keeps the other face where the design says so, and gives the rebuilt one alone where it was saved before", async () => {
    // Two walls of a 10 mm square, 3 high; the one along y = 0 matched from x = 0 to a wall that ends at x = -5.
    const wall = (id: number, sketch: number, curves: string[], name: string): Json => ({ id, type: "surface_extrude", name, sketch, curves, extent: { distance: "3" }, body_names: [name] });
    const design = (over: Json) => converted(documentOf([outlines(1, XY, square(0, 0, 10)), wall(2, 1, ["l0", "l1"], "S"), outlines(3, XY, square(-15, 0, 10)), wall(4, 3, ["l0"], "T"), { id: 5, type: "surface_match", name: "Match", body: "S", faces: [[5, 0, 1.5]], target: "T", edges: [[-5, 0, 1.5]], order: "g1", ...over }]));
    for (const [over, area, faces] of [[{ keep_other_faces: true }, 75, 2], [{}, 45, 1]] as const) {
      const { report, measures } = await design(over);
      expect(report.left_out).toEqual([]);
      expect(measures["S"]!.area_mm2).toBeCloseTo(area, 6);
      expect(measures["S"]!.faces).toBe(faces);
    }
  });
});

describe("lengths in the design's own unit", () => {
  const param = (name: string, expr: string, unit: string, model = false) => ({ name, expr, unit, comment: "", model });
  const PARAMS = [param("w", "2", "in"), param("n", "3", ""), param("t", "5", "mm"), param("half", "w/2 + 1", "in"), param("d1", "0.5", "in", true), param("d2", "w - 1", "in", true), param("d3", "n*2", "in", true)];
  const rod = (id: number, height: string) => ({ id, type: "cylinder", name: `Rod${id}`, base: [10 * id, 0, 0], axis: [0, 0, 1], radius: "1", height, operation: "new_body", body_names: [`B${id}`] });
  // The heights solidcraft makes of each value: a plain number is in mm, a number in an expression in the design's unit.
  const HEIGHTS: Readonly<Record<string, readonly [inch: number, mm: number]>> = { "2": [2, 2], "2 in": [50.8, 50.8], w: [50.8, 50.8], n: [76.2, 3], t: [5, 5], half: [50.8, 50.8], "1 + 1": [50.8, 2], "w - 1": [25.4, 49.8], "n * 2": [152.4, 6], d1: [12.7, 12.7], d2: [25.4, 25.4], "d1 + 1": [38.1, 13.7], d3: [152.4, 152.4], "w * n": [152.4, 152.4], "t + 1": [30.4, 6] };

  it("come to what solidcraft makes of them", async () => {
    for (const [k, units] of [[0, "in"], [1, "mm"]] as const) {
      const { report, measures } = await converted(documentOf(Object.keys(HEIGHTS).map((h, i) => rod(i + 1, h)), { units, params: PARAMS }));
      expect(report.left_out).toEqual([]);
      Object.entries(HEIGHTS).forEach(([value, heights], i) => expect(measures[`B${i + 1}`]!.bbox.max[2], `${value} in ${units}`).toBeCloseTo(heights[k], 6));
      if (units === "in") expect(report.changed).toContainEqual({ feature: "Rod8", what: expect.stringContaining('"w - 1" is the number 25.4') });
    }
  });

  it("stay expressions where they mean the same", async () => {
    const { ops, measures } = await converted(documentOf([rod(1, "w")], { units: "in", params: PARAMS }));
    expect(measures["B1"]!.bbox.max[2]).toBeCloseTo(50.8, 6);
    expect(ops.execute("parameters.change", { name: "w", expression: "3 in" }, { intent: "taller", expected_revision: ops.revision, operationId: "taller" }).ok).toBe(true);
    expect(kernel.take({ op: "measure", body: ops.displayBodies()[0]!.body }).bbox.max[2]).toBeCloseTo(76.2, 6);
  });

  it("refuses parameters that write themselves out without end", async () => {
    // Each reads the one before twice: written out, the last would be a million copies of the first.
    const chain = Array.from({ length: 20 }, (_, i) => param(`d${i + 1}`, i ? `d${i} + d${i}` : "1", "mm", true));
    const { report, volumes } = await converted(documentOf([rod(1, "d20"), rod(2, "d5"), rod(3, "loop")], { params: [...chain, param("loop", "loop + 1", "mm", true)] }));
    expect(why(report)).toEqual([expect.stringContaining("too long"), expect.stringContaining("reads itself")]);
    expect(volumes["B2"]).toBeCloseTo(16 * Math.PI, 6);
  });
});

describe("what a feature picks", () => {
  const round = (at: number[], over: Json = {}): Json => ({ id: 9, type: "fillet", name: "Round", edges: [at], radius: "1", ...over });
  const CORNER = 1000 - (1 - Math.PI / 4) * 10;

  it("is the edge at the place, and the nearest one is said to be a guess", async () => {
    const at = await converted(documentOf([PLATE, round([5, 0, 10])]));
    expect(at.report.changed).toEqual([]);
    expect(at.volumes["P"]).toBeCloseTo(CORNER, 6);
    const beside = await converted(documentOf([PLATE, round([5, 0, 9.8])]));
    expect(what(beside.report)).toEqual([expect.stringMatching(/nothing is at the edge .* 0\.20 mm away, is taken/)]);
    expect(why((await converted(documentOf([PLATE, round([5, 0, 5])]))).report), "nothing near").toEqual([expect.stringContaining("not on the model")]);
  });

  it("is never on another body than the one it names", async () => {
    const other = await converted(documentOf([PLATE, round([5, 0, 10], { body: "Lost" })]));
    expect(why(other.report)).toEqual([expect.stringContaining('"Lost", which is not in the design')]);
    expect(other.volumes["P"]).toBeCloseTo(1000, 6);
    // Two bodies share the place: the named one is rounded.
    const twin = await converted(documentOf([PLATE, box(2, "Q", [5, -5, 0], [10, 10, 10]), round([5, 0, 10], { body: "Q" })]));
    expect(twin.volumes).toEqual({ P: expect.closeTo(1000, 6), Q: expect.closeTo(CORNER, 6) });
  });
});

describe("a round with a radius per edge", () => {
  const Q = box(2, "Q", [20, -5, 0], [10, 10, 10]);
  const round = (over: Json): Json => ({ id: 9, type: "fillet", name: "Round", radius: "1", ...over });
  /** What a round of radius `r` takes off an edge of 10 mm. */
  const off = (r: number) => (1 - Math.PI / 4) * r * r * 10;

  it("rounds the edges of each body it is on", async () => {
    const { report, volumes } = await converted(documentOf([PLATE, Q, round({ edges: [[-5, -5, 5], [5, 5, 5], [20, -5, 5], [30, 5, 5]], edge_radii: ["1", "2", "1", "2"] })]));
    expect(report).toMatchObject({ left_out: [], changed: [] });
    expect(volumes).toEqual({ P: expect.closeTo(1000 - off(1) - off(2), 6), Q: expect.closeTo(1000 - off(1) - off(2), 6) });
  });

  it("says that rounds of different radii that meet make another corner", async () => {
    const at = (edges: number[][]) => converted(documentOf([PLATE, round({ edges, edge_radii: ["1", "2"] })]));
    expect(what((await at([[0, -5, 10], [5, 0, 10]])).report)).toEqual([expect.stringContaining("meet at a corner")]);
    expect((await at([[0, -5, 10], [0, 5, 10]])).report.changed).toEqual([]);
    // One radius, written in two ways.
    const alike = (radii: string[]) => converted(documentOf([PLATE, round({ edges: [[0, -5, 10], [5, 0, 10]], edge_radii: radii })], { params: [{ name: "r", expr: "1" }] }));
    const same = await alike(["1", "1"]), sum = await alike(["1", "0.5 + 0.5"]), named = await alike(["1", "r"]);
    expect([sum.volumes["P"], named.volumes["P"]]).toEqual([same.volumes["P"], same.volumes["P"]]);
    expect([...what(same.report), ...what(sum.report)]).toEqual([]);
    expect(what(named.report)).toEqual([expect.stringContaining("share one: 1, no longer r")]);
  });

  it("rounds the edges of a face it picks too", async () => {
    const of = async (over: Json) => (await converted(documentOf([PLATE, round(over)]))).volumes["P"]!;
    const top = await of({ edges: [], faces: [[0, 0, 10]] });
    expect(top).toBeLessThan(1000 - 3 * off(1));
    expect(await of({ edges: [[0, -5, 0]], edge_radii: ["2"], faces: [[0, 0, 10]] })).toBeCloseTo(top - off(2), 6);
  });
});

describe("a feature that became several steps", () => {
  // Two regions apart are a body each in solidcraft, and a step each here.
  const PAIR = [outlines(1, XY, square(0, 0, 2), square(10, 0, 2)), { ...extrude(2, 1, { distance: "1" }, "A"), body_names: ["A", "B"] }];

  it("is taken whole by what names it", async () => {
    const moved = await converted(documentOf([...PAIR, { id: 3, type: "move", name: "Lift", bodies: [], body_features: [2], translate: ["0", "0", "5"] }]));
    expect(moved.report).toMatchObject({ left_out: [], changed: [] });
    expect([moved.measures["A"]!.bbox.min[2], moved.measures["B"]!.bbox.min[2]]).toEqual([5, 5]);
  });

  it("is repeated whole by a pattern", async () => {
    const { report, ops } = await converted(documentOf([...PAIR, { id: 3, type: "pattern", name: "Rows", features: [2], pattern: { type: "rectangular", dir1: [0, 1, 0], count1: "2", spacing1: "5" }, body_names: ["C", "D"] }]));
    expect(report.left_out).toEqual([]);
    expect(ops.displayBodies()).toHaveLength(4);
  });
});

describe("what NuoCAD keeps no place for", () => {
  it("is told setting by setting, once each", async () => {
    const { report } = await converted(documentOf([{ ...PLATE, brand_new: "wavy", nested: { way: 1 } }, { id: 2, type: "fillet", name: "Round", edges: [[5, 0, 10], [-5, 0, 10]], radius: "1", overflow: "roll_past", tangent_chain: true }]));
    expect(report.changed).toEqual([
      { feature: "Box1", what: `solidcraft's setting "brand new" (wavy) is not carried over` },
      { feature: "Box1", what: `solidcraft's setting "nested" is not carried over` },
      { feature: "Round", what: expect.stringContaining('"overflow" (roll_past)') },
    ]);
  });

  it("is told of the design as a whole, by its name or by the word the file has", async () => {
    const { report } = await converted(
      documentOf([PLATE], {
        units: "in", configs: { rows: [{ name: "Long" }] }, notes: [{ text: "x" }], bend_notes: [{ text: "y" }], named_views: [{ name: "Front" }], links: { 1: { path: "a.sc" } }, assembly: { joints: [{ id: 1 }] }, drawings: [{ name: "Sheet" }], quantum_foam: [1],
        appearances: { bodies: {}, faces: [{ at: [0, 0, 0] }], components: { 1: { color: [1, 2, 3] } } }, visibility: { hidden_bodies: ["P"] }, metadata: { shop: "x" },
        // Empty, or nothing of the model.
        welds: [], gears: {}, next_id: 9, plane_extents: { 1: [0, 0, 1, 1] },
      }),
    );
    expect(report.left_out.map((x) => x.feature).sort()).toEqual(["Colours of components", "Colours of single faces", "Configurations", "Drawings", "Joints", "Linked designs", "Named views", "Notes", "quantum foam"]);
    expect(what(report).sort()).toEqual([expect.stringContaining("it is in in"), expect.stringContaining("shop"), expect.stringContaining("hidden")].sort());
    expect(report.left_out.length).toBeLessThan(MAX_TOLD);
  });

  it("is told of a sketch: its fixed points stay fixed, its patterns no longer follow", async () => {
    const sketch = outlines(1, XY, square(0, 0, 2)) as { sketch: { points: Json[] } & Json };
    sketch.sketch.points[1]!["fixed"] = true;
    Object.assign(sketch.sketch, { patterns: [{ id: "x" }], groups: [{ name: "g" }] });
    const { ops, report } = await converted(documentOf([sketch as unknown as Json]));
    const model = [...builtDesign(ops).sketches.values()][0]!.model;
    expect(model.points.filter((p) => p.fixed).map((p) => p.id)).toEqual(expect.arrayContaining(["p0"]));
    expect(model.points.find((p) => p.id === "p1")!.fixed).toBeFalsy();
    expect(what(report)).toEqual([expect.stringContaining("1 sketch pattern"), "its groups are left out"]);
  });

  it("counts a feature the file is damaged at", async () => {
    const { report } = await converted(documentOf([PLATE, 7 as unknown as Json, null as unknown as Json]));
    expect(report).toMatchObject({ features: 3, converted: 1, left_out: [{ feature: "2 features", why: expect.stringContaining("damaged") }] });
  });
});

describe("where things stand", () => {
  const turned = [[0, 1, 0, 0], [-1, 0, 0, 0], [0, 0, 1, 0], [100, 0, 0, 1]];

  it("says that a mirrored component stands at its parent's origin", async () => {
    const { report } = await converted(documentOf([box(1, "Part", [0, 0, 0], [1, 1, 1], { component: 1 })], { components: [{ id: 1, name: "Arm", parent: 0 }], occurrences: [{ id: 1, component: 1, parent: 0, transform: [[-1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [9, 0, 0, 1]] }] }));
    expect(report.changed).toEqual([{ feature: "Arm", what: expect.stringContaining("mirrored or scaled") }]);
  });

  it("says that a component below a missing one is left out, and where its features stand", async () => {
    const { report, volumes } = await converted(documentOf([box(1, "Part", [0, 0, 0], [1, 1, 1], { component: 2 })], { components: [{ id: 2, name: "Hand", parent: 9 }] }));
    expect(report.left_out).toEqual([{ feature: "Hand", type: "component", why: expect.stringContaining("not in the design") }]);
    expect(report.changed).toEqual([{ feature: "Box1", what: expect.stringContaining("its component is not in the design") }]);
    expect(volumes["Part"]).toBeCloseTo(1, 9);
  });

  it("cuts and drills the bodies of the component a feature is scoped to, and no other", async () => {
    const arm = { components: [{ id: 1, name: "Arm", parent: 0 }], occurrences: [{ id: 1, component: 1, parent: 0 }] }, scope = { component: 1, participants: ["*component:1"], body_names: [] };
    const { report, volumes } = await converted(
      documentOf([PLATE, box(2, "Q", [-5, -5, 0], [10, 10, 10], { component: 1 }), box(3, "", [0, 0, 0], [2, 2, 2], { operation: "cut", ...scope }), { id: 4, type: "hole", name: "Hole", position: [-3, -3, 10], direction: [0, 0, -1], diameter: "2", hole: { type: "simple" }, ...scope }], arm),
    );
    expect(report.left_out).toEqual([]);
    expect(volumes).toEqual({ P: expect.closeTo(1000, 6), Q: expect.closeTo(1000 - 8 - 10 * Math.PI, 6) });
  });

  it("counts a body the file moved into a component among that component's", async () => {
    const arm = { components: [{ id: 1, name: "Arm", parent: 0 }], occurrences: [{ id: 1, component: 1, parent: 0 }] };
    const bodies = [PLATE, box(2, "Q", [20, 0, 0], [10, 10, 10])], long = [0, 0, 0], size = [40, 2, 2];
    const cut = (over: Json) => converted(documentOf([...bodies, box(3, "", long, size, { operation: "cut", body_names: [], ...over })], { ...arm, body_components: { Q: 1 } }));
    const scoped = await cut({ participants: ["*component:1"] });
    expect(scoped.report.left_out).toEqual([]);
    expect(scoped.volumes).toEqual({ P: expect.closeTo(1000, 6), Q: expect.closeTo(1000 - 40, 6) });
    // Without a scope it reaches its own component's bodies only: Q is none of the design's own any more.
    const own = await cut({});
    expect(own.volumes).toEqual({ P: expect.closeTo(1000 - 20, 6), Q: expect.closeTo(1000, 6) });
  });

  it("parts a body of another component that a scoped cut goes through", async () => {
    const arm = { components: [{ id: 1, name: "Arm", parent: 0 }], occurrences: [{ id: 1, component: 1, parent: 0 }] };
    const { report, volumes } = await converted(documentOf([box(1, "A", [0, 0, 0], [10, 10, 10], { component: 1 }), box(2, "", [4, -1, -1], [2, 12, 12], { operation: "cut", participants: ["*component:1"], body_names: ["A (1)"] })], arm));
    expect(report).toMatchObject({ left_out: [], changed: [] });
    expect(volumes).toEqual({ A: expect.closeTo(400, 6), "A (1)": expect.closeTo(400, 6) });
  });

  it("keeps the pieces of a moved body, and a body moved again, in their component", async () => {
    const places = { components: [{ id: 1, name: "Arm", parent: 0 }, { id: 2, name: "Leg", parent: 0 }], occurrences: [{ id: 1, component: 1, parent: 0 }, { id: 2, component: 2, parent: 0 }], body_components: { Q: 1 } };
    const Q = box(1, "Q", [0, 0, 0], [10, 10, 10]), shave = (id: number, scope: string) => box(id, "", [0, 0, 9], [10, 10, 1], { operation: "cut", body_names: [], participants: [scope] });
    const parted = [Q, box(2, "", [4, 0, 0], [2, 10, 10], { operation: "cut", participants: ["Q"], body_names: ["Q (1)"] })];
    const at = (r: Awaited<ReturnType<typeof converted>>) => Object.fromEntries([...builtDesign(r.ops).bodies].map(([n, b]) => [n, r.ops.getState().components!.find((k) => k.id === b.component)?.name]));
    const pieces = await converted(documentOf([...parted, shave(3, "*component:1")], places));
    expect(pieces.volumes).toEqual({ Q: expect.closeTo(360, 6), "Q (1)": expect.closeTo(360, 6) });
    expect(at(pieces)).toEqual({ Q: "Arm", "Q (1)": "Arm" });
    const split = await converted(documentOf([Q, { id: 2, type: "split", name: "Split", body: "Q", plane: { type: "offset", base: XY, distance: "5" }, body_names: ["Q (1)"] }, box(3, "", [0, 0, 0], [1, 1, 10], { operation: "cut", body_names: [], participants: ["*component:1"] })], places));
    expect(split.volumes).toEqual({ Q: expect.closeTo(495, 6), "Q (1)": expect.closeTo(495, 6) });
    expect(at(split)).toEqual({ Q: "Arm", "Q (1)": "Arm" });
    // The thin piece the plane faces has the name in a file saved before solidcraft 0.77, whatever the sizes; since then the
    // file says which piece has it (#40156), or that none was recorded: the largest.
    const thin = (over: Record<string, unknown>) => converted(documentOf([Q, { id: 2, type: "split", name: "Split", body: "Q", plane: { type: "offset", base: XY, distance: "8" }, body_names: ["Q (1)"], ...over }], places));
    const [older, newer, first, empty] = [await thin({}), await thin({ name_kept_by: [[1, "piece:1"]] }), await thin({ name_kept_by: [[1, "piece:0"]] }), await thin({ name_kept_by: [] })];
    for (const r of [older, first]) expect(r.volumes).toEqual({ Q: expect.closeTo(200, 6), "Q (1)": expect.closeTo(800, 6) });
    for (const r of [newer, empty]) expect(r.volumes).toEqual({ Q: expect.closeTo(800, 6), "Q (1)": expect.closeTo(200, 6) });
    for (const r of [older, newer, first, empty]) expect(at(r)).toEqual({ Q: "Arm", "Q (1)": "Arm" });
    const again = await converted(documentOf([Q, { id: 2, type: "body_transfer", name: "Move", bodies: ["Q"], to: 2 }, shave(3, "*component:2")], places));
    expect(again.volumes).toEqual({ Q: expect.closeTo(900, 6) });
    expect(at(again)).toEqual({ Q: "Leg" });
    const back = await converted(documentOf([Q, { id: 2, type: "body_transfer", name: "Move", bodies: ["Q"], to: 0 }], places));
    expect(back.report.left_out).toEqual([]);
    expect(at(back)["Q"]).not.toBe("Arm");
    expect(back.report.changed).toEqual([]);
    const up = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 50, 1]];
    const far = await converted(documentOf([Q, { id: 2, type: "body_transfer", name: "Move", bodies: ["Q"], from: 1, to: 0, transform: up }], { ...places, occurrences: [{ ...places.occurrences[0]!, transform: up }] }));
    expect(what(far.report)).toEqual([expect.stringContaining("placed elsewhere")]);
  });

  it("takes from the projected halves of a circle the one the file has", async () => {
    const points = (link: Json) => [{ id: "origin", pos: [0, 0], fixed: true }, { id: "q0", pos: [2, 0], ...link }, { id: "q1", pos: [-2, 0], ...link }];
    const arcs = (link: Json) => [{ id: "low", type: "arc", c: 0, a: 2, b: 1, ...link }, { id: "high", type: "arc", c: 0, a: 1, b: 2, ...link }];
    const from = { link: "L" };
    const { report, measures } = await converted(
      documentOf([
        { id: 1, type: "sketch", name: "Halves", plane: XY, sketch: { points: points({}), curves: arcs({}), constraints: [] } },
        extrude(2, 1, { distance: "3" }, "Rod"),
        { id: 3, type: "sketch", name: "Top", plane: { type: "offset", base: XY, distance: "3" }, sketch: { points: points(from), curves: [...arcs(from).reverse(), { id: "chord", type: "line", a: 1, b: 2 }], constraints: [], links: [{ id: "L", kind: "project", source: { type: "face", at: [0, 0, 3] } }] } },
        extrude(4, 3, { distance: "1" }, "Low", { profiles: { type: "curves", loops: [["low", "chord"]] } }),
        extrude(5, 3, { distance: "1" }, "High", { profiles: { type: "curves", loops: [["high", "chord"]] } }),
      ]),
    );
    expect(report.left_out).toEqual([]);
    expect([measures["Low"]!.bbox.min[1], measures["Low"]!.bbox.max[1]]).toEqual([expect.closeTo(-2, 6), expect.closeTo(0, 6)]);
    expect([measures["High"]!.bbox.min[1], measures["High"]!.bbox.max[1]]).toEqual([expect.closeTo(0, 6), expect.closeTo(2, 6)]);
  });

  it("puts a body in the component it was moved into", async () => {
    const put = (transform: number[][], over: Json = {}) => converted(documentOf([PLATE, box(2, "Q", [20, 0, 0], [1, 1, 1])], { components: [{ id: 1, name: "Arm", parent: 0 }], occurrences: [{ id: 1, component: 1, parent: 0, transform }], body_components: { Q: 1, Lost: 1, P: 0 }, ...over }));
    const { ops, report } = await put([[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]]);
    expect(report).toMatchObject({ left_out: [], changed: [] });
    const [p, q] = ["P", "Q"].map((n) => ops.displayBodies().find((b) => b.name === n)!);
    expect(p!.component ?? "root").toBe("root");
    expect(ops.displayPlacements().first.has(q!.component!)).toBe(true);
    // Without an offset the file has its coordinates read in the turned component, which puts it elsewhere.
    expect((await put(turned)).report.left_out).toEqual([{ feature: "Q", type: "component", why: expect.stringContaining("placed differently") }]);
    // With the offset upstream records when it moves a body there, it keeps its place in the design, as here.
    const back = [[0, -1, 0, 0], [1, 0, 0, 0], [0, 0, 1, 0], [0, 100, 0, 1]];
    const kept = await put(turned, { body_offsets: { Q: back } });
    expect(kept.report).toMatchObject({ left_out: [], changed: [] });
    expect(builtDesign(kept.ops).bodies.get("Q")!.component).not.toBe("root");
    const total = kept.ops.read("component.properties", { component: "root" });
    expect(total.ok && (total.value as { total: { bbox: { max: number[] } } }).total.bbox.max[0]).toBeCloseTo(21, 6);
    expect((await put(turned, { body_offsets: { Q: turned } })).report.left_out).toHaveLength(1);
  });

  it("lays a sketch at an expression's distance on a construction plane that follows it", async () => {
    const { ops, report, steps, measures } = await converted(documentOf([outlines(1, { type: "offset", base: XY, distance: "lift" }, square(0, 0, 2)), extrude(2, 1, { distance: "1" }, "B")], { params: [{ name: "lift", expr: "7", unit: "mm", comment: "", model: false }] }));
    expect(report).toMatchObject({ left_out: [], changed: [] });
    expect(steps("construct.plane.offset")).toHaveLength(1);
    expect(measures["B"]!.bbox.min[2]).toBeCloseTo(7, 9);
    expect(ops.execute("parameters.change", { name: "lift", expression: "9" }, { intent: "higher", expected_revision: ops.revision, operationId: "higher" }).ok).toBe(true);
    expect(kernel.take({ op: "measure", body: ops.displayBodies()[0]!.body }).bbox.min[2]).toBeCloseTo(9, 9);
  });

  it("turns bodies about their own centre where the file says so", async () => {
    // The file was saved when the box was elsewhere: solidcraft turns it about its centre as it is.
    const { report, measures } = await converted(documentOf([box(1, "A", [10, 0, 0], [4, 2, 2]), { id: 2, type: "move", name: "Turn", bodies: ["A"], translate: ["0", "0", "0"], rotate_axis: [0, 0, 1], origin: [0, 0, 0], angle: "90", follows_bodies: [0, 0, 0] }]));
    expect(report).toMatchObject({ left_out: [], changed: [] });
    expect(measures["A"]!.bbox).toMatchObject({ min: [expect.closeTo(11, 6), expect.closeTo(-1, 6), expect.closeTo(0, 6)], max: [expect.closeTo(13, 6), expect.closeTo(3, 6), expect.closeTo(2, 6)] });
    const copied = await converted(documentOf([box(1, "A", [0, 0, 0], [1, 1, 1]), { id: 2, type: "move", name: "Copy", bodies: ["A"], translate: ["5", "0", "0"], copy: true, copy_frames: [turned], body_names: ["B"] }]));
    expect(why(copied.report)).toEqual([expect.stringContaining("another place")]);
  });
});

describe("files a design holds", () => {
  const packed = (features: Json[], blobs: Record<string, Uint8Array>, over: Json = {}) => zipSync({ "container.json": strToU8(JSON.stringify({ format: "solidcraft-container/1" })), "document.json": documentOf(features, over), ...blobs });
  const nameOf = (bytes: Uint8Array, extension: string) => `blobs/${sha256Bytes(bytes)}.${extension}`;

  it("brings in the bodies of a STEP file, and stops at the last one whatever the design says", async () => {
    const step = read("step/cylinder_twice.step"), name = nameOf(step, "step");
    const made = (over: Json) => converted(packed([{ id: 1, type: "import", name: "Import", file: "c.step", step: "", step_blob: name, ...over }], { [name]: step }));
    const { report, volumes } = await made({ body_names: ["One"] });
    expect(report).toMatchObject({ converted: 1, left_out: [] });
    expect(Object.keys(volumes)).toEqual(["One"]);
    const many = await made({ body_names: Array.from({ length: 5000 }, (_, i) => `N${i}`) });
    expect(what(many.report)).toEqual([expect.stringMatching(/^only \d of its 5000 bodies/)]);
  });

  // Upstream #40672: an import saved before it read an inch written as a complex factor as 1 mm, where the factor's first
  // record is empty (src/ops/stepUnits.ts); one saved since says `complex_unit_factors`.
  it("brings an inch file in at the size the design had it", async () => {
    const text = new TextDecoder().decode(read("step/cylinder_twice.step"));
    const inch = (factor: string) => strToU8(text.replace("GLOBAL_UNIT_ASSIGNED_CONTEXT((#1,", "GLOBAL_UNIT_ASSIGNED_CONTEXT((#9000,").replace(/^ENDSEC;\s*END-ISO-10303-21;/mu, (end) => `#9000=( CONVERSION_BASED_UNIT('INCH',#9001) LENGTH_UNIT() NAMED_UNIT(*) );\n#9001=${factor};\n#9002=( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.) );\n${end}`));
    const size = async (step: Uint8Array, over: Json = {}) => {
      const name = nameOf(step, "step");
      const { report, volumes } = await converted(packed([{ id: 1, type: "import", name: "Import", file: "c.step", step: "", step_blob: name, body_names: ["One"], ...over }], { [name]: step }));
      expect(report).toMatchObject({ converted: 1, left_out: [], changed: [] });
      return volumes["One"]!;
    };
    const mm = await size(read("step/cylinder_twice.step")), real = mm * 25.4 ** 3;
    const emptyFirst = inch("(LENGTH_MEASURE_WITH_UNIT()MEASURE_WITH_UNIT(LENGTH_MEASURE(25.4),#9002))");
    expect(await size(emptyFirst)).toBeCloseTo(mm, 6);
    expect((await size(emptyFirst, { complex_unit_factors: true })) / real).toBeCloseTo(1, 9);
    expect((await size(inch("(MEASURE_WITH_UNIT(LENGTH_MEASURE(25.4),#9002)LENGTH_MEASURE_WITH_UNIT())"))) / real).toBeCloseTo(1, 9);
  });

  it("turns a canvas as far as the file has it, in the component it is in", async () => {
    const png = read("images/palette.png"), picture = nameOf(png, "png");
    // solidcraft keeps the angle in radians.
    const canvas = { name: "Plan", image_blob: picture, plane: XY, center: [0, 0], width: 40, angle: Math.PI / 2, height: 3, visible: false, component: 1 };
    const { ops, report } = await converted(packed([], { [picture]: png }, { canvases: [canvas], components: [{ id: 1, name: "Arm", parent: 0 }], occurrences: [{ id: 1, component: 1, parent: 0 }] }));
    const made = ops.getState().canvases![0]!;
    expect(made.angle).toBeCloseTo(90, 9);
    expect(made.component).toBe(ops.getState().components!.find((c) => c.name === "Arm")!.id);
    expect(what(report)).toEqual([expect.stringContaining("stretched"), expect.stringContaining("hidden")]);
  });

  it("lays a canvas with the axes solidcraft has", async () => {
    const png = read("images/palette.png"), picture = nameOf(png, "png"), XZ = { type: "origin", name: "XZ" };
    const laid = async (plane: Json, over: Json = {}) => {
      const { ops, report } = await converted(packed([PLATE], { [picture]: png }, { canvases: [{ name: "Plan", image_blob: picture, plane, center: [1, 2], width: 4, ...over }] }));
      return { plane: ops.getState().canvases[0]!.plane, report };
    };
    // Saved before solidcraft laid them upright: its top along -Z.
    const old = await laid(XZ), now = await laid({ type: "flipped", base: XZ });
    expect([old.plane.yDir[2], now.plane.yDir[2]]).toEqual([-1, 1]);
    expect([...what(old.report), ...what(now.report)]).toEqual([]);
    const frame = (origin: number[], x: number[]) => ({ type: "face", at: [0, 0, 10], plane: { origin, x_dir: x, y_dir: [-x[1]!, x[0], 0] } });
    const moved = await laid(frame([3, 2, 10], [0, 1, 0]));
    expect(moved.plane).toMatchObject({ origin: [3, 2, 10], xDir: [0, 1, 0] });
    expect(what(moved.report)).toEqual([expect.stringContaining("another way")]);
    // The face has gone up to 10 since the image was laid on it at 6, and took the image along.
    const lifted = await laid(frame([0, 0, 6], [1, 0, 0]));
    expect(lifted.plane.origin).toEqual([0, 0, 10]);
    expect(lifted.report.changed).toEqual([]);
    expect(what((await laid(XY, { component: 7 })).report)).toEqual([expect.stringContaining("its component is not in the design")]);
  });

  it("brings in a mesh and a canvas", async () => {
    const png = read("images/palette.png"), picture = nameOf(png, "png");
    const mesh = { name: "Tetra", positions: [[0, 0, 0], [6, 0, 0], [0, 6, 0], [0, 0, 6]], triangles: [[0, 2, 1], [0, 1, 3], [1, 2, 3], [0, 3, 2]] };
    const { report, volumes, steps } = await converted(packed([{ id: 1, type: "mesh_import", name: "Mesh", meshes: [mesh], body_names: ["Tetra"] }], { [picture]: png }, { canvases: [{ name: "Plan", image_blob: picture, plane: XY, center: [5, 5], width: 40, opacity: 0.3 }, { name: "Gone", image_blob: `blobs/${"a".repeat(64)}.png`, plane: XY }] }));
    expect(volumes["Tetra"]).toBeCloseTo(36, 6);
    expect(steps("canvas.insert")).toHaveLength(1);
    expect(report.left_out).toEqual([{ feature: "Gone", type: "canvas", why: expect.stringContaining("holds no") }]);
  });
});
