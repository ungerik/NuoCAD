// solid.chamfer (upstream's, at b01cd951): the three sizes, which face the first distance is along, the tangent chain, the
// roles its bevels get, what it refuses, and how it follows an amend. Volumes and normals are analytic: a bevel with legs
// a and b along an edge of length L between square faces takes a·b·L/2 off.

import { describe, expect, it } from "vitest";
import { MAX_FILLET_REFS, PilotCadOps } from "../src/ops/cadops.js";
import { firstFaces, type ChainEdge } from "../src/kernel/chamferSides.js";
import type { SolidChamferParams } from "../src/ops/chamfer.js";
import type { EntityRef } from "../src/log/document.js";
import { box, expectClose, kernel, meta, must, refused, solver } from "./support.js";

const BOX_V = 40 * 30 * 20;
const newOps = () => new PilotCadOps(kernel, solver);
const volume = (ops: PilotCadOps, body = "Box") => must(ops.inspect.measure({ body })).bodies[0]!.measures.volume_mm3!;
const chamfer = (ops: PilotCadOps, params: SolidChamferParams) => ops.solid.chamfer(params, meta(ops, "break the edge"));
const topologyOf = (ops: PilotCadOps, step: string) => ops.getState().steps.find((s) => s.stepId === step)!.topology!;
/** The edge between two faces of a step, whichever way round its role names them. */
const edge = (ops: PilotCadOps, step: string, a: string, b: string): { step: string; role: string } => {
  const e = topologyOf(ops, step).edges.find((x) => x.role === `${a}|${b}` || x.role === `${b}|${a}`);
  if (!e) throw new Error(`no edge ${a}|${b} among ${topologyOf(ops, step).edges.map((x) => x.role).join(", ")}`);
  return { step, role: e.role };
};
const normalOf = (ops: PilotCadOps, step: string, role: string) => topologyOf(ops, step).faces.find((f) => f.role === role)?.normal ?? null;
const unit = (v: number[]) => v.map((x) => x / Math.hypot(...v));

function boxed() {
  const ops = newOps();
  const { sketch, rect, extrude } = box(ops);
  return { ops, base: extrude.feature!, sketch: sketch.feature!, rect: rect.feature! };
}

/** Cuts what `draw` sketches on XY out of the targets, `depth` up from the bottom; the cut's step. */
function cut(ops: PilotCadOps, draw: () => ReturnType<PilotCadOps["sketch"]["finish"]>, depth: number, targets = ["Box"]): string {
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch to cut")));
  must(draw());
  must(ops.sketch.finish({}, meta(ops, "done")));
  return must(ops.solid.extrude({ distance: depth, operation: "cut", targets }, meta(ops, "cut it"))).feature!;
}

describe("solid.chamfer sizes", () => {
  it("cuts an equal chamfer and names its face after the edge", () => {
    const { ops, base } = boxed();
    const e = edge(ops, base, "top", "side:l1");
    const r = must(chamfer(ops, { edges: [e], distance: 2 }));
    expect(r.evaluation.status).toBe("ok");
    expectClose(volume(ops), BOX_V - (2 * 2 * 40) / 2);
    const faces = topologyOf(ops, r.feature!).faces.map((f) => f.role).sort();
    expect(faces).toEqual(["bottom", "side:l1", "side:l2", "side:l3", "side:l4", "top", `${r.feature}:blend(${e.role})`].sort());
    expectClose(normalOf(ops, r.feature!, `${r.feature}:blend(${e.role})`), unit([0, -1, 1]));
  });

  it("measures the first distance along the face that faces up most, and along the other with flip", () => {
    for (const [flip, legs] of [[undefined, [2, 5]], [false, [2, 5]], [true, [5, 2]]] as const) {
      const { ops, base } = boxed();
      const e = edge(ops, base, "top", "side:l1");
      const r = must(chamfer(ops, { edges: [e], distance: 2, distance2: 5, ...(flip === undefined ? {} : { flip }) }));
      expectClose(volume(ops), BOX_V - (2 * 5 * 40) / 2);
      // legs: how far along the top, then down the side.
      expectClose(normalOf(ops, r.feature!, `${r.feature}:blend(${e.role})`), unit([0, -legs[1], legs[0]]));
    }
  });

  it.each([5, 8, 30])("measures along the top of a cone of radius %d too, whatever its size", (radius) => {
    const ops = newOps();
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    must(ops.sketch.circleCenter({ center: [0, 0], radius }, meta(ops, "the base")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const ex = must(ops.solid.extrude({ distance: 10, taper: -10, name: "Cone" }, meta(ops, "narrower to the top"))).feature!;
    const before = volume(ops, "Cone");
    const rim = topologyOf(ops, ex).edges.find((x) => x.role.includes("top"))!;
    must(chamfer(ops, { edges: [{ step: ex, role: rim.role }], distance: 0.5, distance2: 2 }));
    // The triangle turned round the axis (Pappus): 0.5 mm along the top, 2 mm down the wall.
    const lean = (10 * Math.PI) / 180;
    const top = radius - 10 * Math.tan(lean);
    const area = (0.5 * 2 * Math.cos(lean)) / 2;
    const centroid = (top + (top - 0.5) + (top + 2 * Math.sin(lean))) / 3;
    expectClose(volume(ops, "Cone"), before - 2 * Math.PI * centroid * area, 1e-6);
  });

  it("takes the side over the bottom, which faces down", () => {
    const { ops, base } = boxed();
    const e = edge(ops, base, "bottom", "side:l1");
    const r = must(chamfer(ops, { edges: [e], distance: 2, distance2: 5 }));
    // 2 up the side, 5 along the bottom.
    expectClose(normalOf(ops, r.feature!, `${r.feature}:blend(${e.role})`), unit([0, -2, -5]));
  });

  it("cuts at an angle to the first face", () => {
    for (const angle of [30, 45, 60]) {
      const { ops, base } = boxed();
      const e = edge(ops, base, "top", "side:l1");
      const down = 2 * Math.tan((angle * Math.PI) / 180);
      const r = must(chamfer(ops, { edges: [e], distance: 2, angle }));
      expectClose(volume(ops), BOX_V - (2 * down * 40) / 2);
      expectClose(normalOf(ops, r.feature!, `${r.feature}:blend(${e.role})`), unit([0, -down, 2]));
    }
  });

  it("chamfers every edge of the body with {all}", () => {
    const { ops, base } = boxed();
    const r = must(chamfer(ops, { edges: { all: base }, distance: 1 }));
    // 6 faces and 12 bevels, which run to a point at each corner. Along the 360 mm of edges they take 1/2 off per mm, and
    // at each corner, where three of them overlap, 3/4 less.
    expect(topologyOf(ops, r.feature!).faces.length).toBe(18);
    expect(topologyOf(ops, r.feature!).faces.filter((f) => f.role.startsWith("face:"))).toEqual([]);
    expectClose(volume(ops), BOX_V - (180 - 8 * 0.75));
  });

  it("chamfers a cylinder's rim", () => {
    const ops = newOps();
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    must(ops.sketch.circleCenter({ center: [0, 0], radius: 10 }, meta(ops, "the pin")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const ex = must(ops.solid.extrude({ distance: 30, name: "Pin" }, meta(ops, "length")));
    const rim = topologyOf(ops, ex.feature!).edges.find((x) => x.role.includes("top"))!;
    must(chamfer(ops, { edges: [{ step: ex.feature!, role: rim.role }], distance: 1, distance2: 3 }));
    // The rim's ring 3 mm high: the cylinder less the cone frustum from r 10 to r 9.
    expectClose(volume(ops, "Pin"), Math.PI * (100 * 27 + (3 * (100 + 90 + 81)) / 3));
  });

  it("takes expressions, and follows the parameter they read", () => {
    const { ops, base } = boxed();
    must(ops.execute("parameters.add", { name: "lead", expression: "2 mm" }, meta(ops, "the lead-in")));
    must(chamfer(ops, { edges: [edge(ops, base, "top", "side:l1")], distance: "lead", distance2: "lead * 2" }));
    expectClose(volume(ops), BOX_V - (2 * 4 * 40) / 2);
    must(ops.execute("parameters.change", { name: "lead", expression: "3 mm" }, meta(ops, "longer")));
    expectClose(volume(ops), BOX_V - (3 * 6 * 40) / 2);
  });
});

describe("solid.chamfer tangent chains", () => {
  /** The box with its four upright edges rounded, so its top edges run on into each other. */
  function rounded() {
    const { ops, base } = boxed();
    const upright = [["side:l1", "side:l2"], ["side:l2", "side:l3"], ["side:l3", "side:l4"], ["side:l1", "side:l4"]].map(([a, b]) => edge(ops, base, a!, b!));
    const round = must(ops.solid.fillet({ edges: upright, radius: 5 }, meta(ops, "round the corners"))).feature!;
    return { ops, round };
  }

  it("follows the edges that run smoothly on, naming each bevel after its own edge", () => {
    for (const tangent_chain of [undefined, true] as const) {
      const { ops, round } = rounded();
      const r = must(chamfer(ops, { edges: [edge(ops, round, "top", "side:l1")], distance: 2, distance2: 1, ...(tangent_chain ? { tangent_chain } : {}) }));
      const bevels = topologyOf(ops, r.feature!).faces.filter((f) => f.role.startsWith(`${r.feature}:blend(`));
      expect(bevels.length).toBe(8);
      expect(new Set(bevels.map((f) => f.role)).size).toBe(8);
      expect(topologyOf(ops, r.feature!).faces.filter((f) => f.role.startsWith("face:"))).toEqual([]);
      // 2 mm along the top all the way round, so it is the same outline inset by 2: 36 × 26 with corners of 3.
      const top = topologyOf(ops, r.feature!).edges.filter((x) => x.role.startsWith("top|") || x.role.endsWith("|top"));
      expect(Math.min(...top.map((x) => x.midpoint[0]))).toBeCloseTo(2, 6);
      expect(Math.min(...top.map((x) => x.midpoint[1]))).toBeCloseTo(2, 6);
    }
  });

  it("gives the same body from any edge of the chain, and from two of them", () => {
    const volumes = [["side:l1"], ["side:l2"], ["side:l1", "side:l3"]].map((sides) => {
      const { ops, round } = rounded();
      must(chamfer(ops, { edges: sides.map((s) => edge(ops, round, "top", s)), distance: 2, distance2: 1 }));
      return volume(ops)!;
    });
    expectClose(volumes[1]!, volumes[0]!);
    expectClose(volumes[2]!, volumes[0]!);
  });

  it("refuses an edge its faces meet smoothly along, by name", () => {
    const { ops, round } = rounded();
    const smooth = topologyOf(ops, round).edges.find((x) => x.role.includes("side:l1") && x.role.includes("blend(") && !x.role.includes("top") && !x.role.includes("bottom"))!;
    const r = must(chamfer(ops, { edges: [edge(ops, round, "top", "side:l1"), { step: round, role: smooth.role }], distance: 1 }));
    expect(r.evaluation.status).toBe("failed");
    expect(JSON.stringify(r.evaluation)).toContain("takes no chamfer");
  });
});

describe("solid.chamfer refusals", () => {
  it("refuses bad params before anything lands, naming the key", () => {
    const { ops, base } = boxed();
    const edges = [edge(ops, base, "top", "side:l1")];
    const at = ops.getState().revision;
    const no = (p: Record<string, unknown>, text: string) => expect(refused(ops.execute("solid.chamfer", { edges, distance: 2, ...p }, meta(ops, "refused")), "BadParams").what).toContain(text);
    no({ distance: 0 }, "/distance");
    no({ distance: -1 }, "/distance");
    no({ distance2: 0 }, "/distance2");
    no({ distance2: 1, angle: 45 }, "`distance2` or `angle`, not both");
    for (const angle of [0, 180, -30, Number.NaN]) no({ angle }, "/angle");
    no({ flip: "yes" }, "/flip");
    no({ tangent_chain: false }, "/tangent_chain");
    no({ body: "Box" }, "/body");
    no({ name: "Lead-in" }, "/name");
    no({ radius: 2 }, "/radius");
    no({ edges: [] }, "/edges");
    no({ edges: [[20, 0, 20]] }, "/edges");
    no({ edges: [edges[0], edges[0]] }, "each edge once");
    no({ edges: Array.from({ length: MAX_FILLET_REFS + 1 }, () => edges[0]) }, "at most");
    refused(chamfer(ops, { edges: [{ step: base, role: "top|side:l9" }], distance: 1 }), "UnresolvedReference");
    expect(ops.getState().revision).toBe(at);
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "open")));
    refused(chamfer(ops, { edges, distance: 1 }), "Disabled");
  });

  it("fails a chamfer that does not fit, naming its edge, and is repaired by an amend", () => {
    const { ops, base } = boxed();
    const e = edge(ops, base, "top", "side:l1");
    const r = must(chamfer(ops, { edges: [edge(ops, base, "bottom", "side:l3"), e], distance: 2, distance2: 25 }));
    expect(r.evaluation.status).toBe("failed");
    expect(JSON.stringify(r.evaluation)).toContain("does not fit at");
    must(ops.amend(r.feature!, { distance2: 5 }, meta(ops, "it has to fit")));
    expectClose(volume(ops), BOX_V - 2 * 200);
  });

  it("refuses two chamfers that fit alone but overlap on the face between them, and is repaired by an amend", () => {
    const { ops, base } = boxed();
    // The top is 30 mm across from l1 to l3: 16 mm from either side is more than it has, 14 is not.
    const [front, back] = [edge(ops, base, "top", "side:l1"), edge(ops, base, "top", "side:l3")];
    const alone = must(chamfer(ops, { edges: [front], distance: 16 }));
    expect(alone.evaluation.status).toBe("ok");
    expectClose(volume(ops), BOX_V - (16 * 16 * 40) / 2);
    must(ops.amend(alone.feature!, { edges: [front, back] }, meta(ops, "both sides")));
    const step = ops.getState().steps.find((s) => s.stepId === alone.feature)!;
    expect(step).toMatchObject({ status: "failed", error: expect.stringContaining("do not fit together") });
    must(ops.amend(alone.feature!, { distance: 14 }, meta(ops, "room for both")));
    expect(ops.getState().steps.find((s) => s.stepId === alone.feature)!.status).toBe("ok");
    expectClose(volume(ops), BOX_V - 14 * 14 * 40);
  });

  it("refuses a second chamfer of an edge the first one cut away", () => {
    const { ops, base } = boxed();
    const e = edge(ops, base, "top", "side:l1");
    must(chamfer(ops, { edges: [e], distance: 2 }));
    const again = must(chamfer(ops, { edges: [e], distance: 1 }));
    expect(again.evaluation.status).toBe("failed");
    expect(JSON.stringify(again.evaluation)).toContain("cut away by an earlier fillet or chamfer");
    expectClose(volume(ops), BOX_V - 80);
  });

  it("refuses an oversized chamfer of a rim, which OCCT builds crossing itself", () => {
    const ops = newOps();
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    must(ops.sketch.circleCenter({ center: [0, 0], radius: 10 }, meta(ops, "the pin")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const ex = must(ops.solid.extrude({ distance: 30, name: "Pin" }, meta(ops, "length")));
    const rim = topologyOf(ops, ex.feature!).edges.find((x) => x.role.includes("top"))!;
    const r = must(chamfer(ops, { edges: [{ step: ex.feature!, role: rim.role }], distance: 11 }));
    expect(r.evaluation.status).toBe("failed");
    expect(JSON.stringify(r.evaluation)).toContain("does not fit");
  });

  it("refuses a chamfer that runs over a whole hole, which OCCT builds without the hole", () => {
    const { ops, base } = boxed();
    must(ops.execute("solid.hole", { position: [20, 8, 20], diameter: 6, depth: 8 }, meta(ops, "a blind hole 5 to 11 mm from the front")));
    const r = must(chamfer(ops, { edges: [edge(ops, base, "top", "side:l1")], distance: 12 }));
    expect(r.evaluation.status).toBe("failed");
    expect(JSON.stringify(r.evaluation)).toContain("does not fit");
    // Short of the hole it is cut, and the hole stays.
    const before = 1200 * 20 - Math.PI * 9 * 8;
    must(ops.amend(r.feature!, { distance: 4 }, meta(ops, "short of the hole")));
    expectClose(volume(ops), before - (4 * 4 * 40) / 2);
  });

  it("refuses a bevel that runs into a hole from another side, which OCCT leaves crossing it", () => {
    const { ops, base } = boxed();
    cut(ops, () => ops.sketch.circleCenter({ center: [20, 5], radius: 3 }, meta(ops, "from below")), 13);
    // The hole ends at z = 13, 5 mm behind the front face: a bevel of 12 mm passes z = 13 there.
    const r = must(chamfer(ops, { edges: [edge(ops, base, "top", "side:l1")], distance: 12 }));
    expect(r.evaluation.status).toBe("failed");
    expect(JSON.stringify(r.evaluation)).toContain("runs into another part of the body");
    const before = BOX_V - Math.PI * 9 * 13;
    must(ops.amend(r.feature!, { distance: 5 }, meta(ops, "clear of the hole")));
    expectClose(volume(ops), before - (5 * 5 * 40) / 2);
  });

  it("says that one of many chamfers does not fit without trying each of them", () => {
    const ops = newOps();
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a star")));
    const points = Array.from({ length: 24 }, (_, k): [number, number] => {
      const r = k % 2 ? 50 : 60, a = (k * Math.PI) / 12;
      return [r * Math.cos(a), r * Math.sin(a)];
    });
    must(ops.sketch.line({ points, closed: true }, meta(ops, "12 points")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const star = must(ops.solid.extrude({ distance: 15, name: "Star" }, meta(ops, "a prism"))).feature!;
    // Each fits alone; those above and below one side face meet on it.
    const r = must(chamfer(ops, { edges: { all: star }, distance: 9 }));
    expect(r.evaluation.status).toBe("failed");
    expect(JSON.stringify(r.evaluation)).toContain("one of them needs more room");
  });

  it("refuses {all} of a step that changed several bodies, when it lands and when an amend makes it so", () => {
    const { ops, base } = boxed();
    box(ops, { p0: [60, 0], p1: [100, 30], name: "Other" });
    const slot = (targets: string[]) => cut(ops, () => ops.sketch.rectangleTwoPoint({ p0: [-5, 0], p1: [105, 5] }, meta(ops, "across both")), 5, targets);
    const both = slot(["Box", "Other"]);
    const e = refused(chamfer(ops, { edges: { all: both }, distance: 1 }), "BadParams");
    expect(e.what).toContain("changed 2 bodies (Box, Other)");
    must(ops.amend(both, { targets: ["Box"] }, meta(ops, "only the box")));
    must(chamfer(ops, { edges: { all: both }, distance: 1 }));
    must(ops.amend(both, { targets: ["Other", "Box"] }, meta(ops, "both again")));
    expect(JSON.stringify(ops.getState().steps.at(-1))).toContain("name the edges to chamfer instead of {all: <step>}");
    expect(base).toBeTruthy();
  });
});

describe("solid.chamfer on an edge a later step changed", () => {
  it.each([
    ["beside its middle", 25, 35],
    ["from its middle on", 20, 30],
  ])("cuts every piece a slot %s left of it", (_, from, left) => {
    const { ops, base } = boxed();
    const e = edge(ops, base, "top", "side:l1");
    cut(ops, () => ops.sketch.rectangleTwoPoint({ p0: [from, 0], p1: [30, 5] }, meta(ops, "a slot")), 20);
    const before = volume(ops);
    expect(must(chamfer(ops, { edges: [e], distance: 1 })).evaluation.status).toBe("ok");
    expectClose(volume(ops), before - left / 2);
  });

  it("cuts the longer edge a join grew it into", () => {
    const { ops, base } = boxed();
    const e = edge(ops, base, "top", "side:l1");
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "more")));
    must(ops.sketch.rectangleTwoPoint({ p0: [40, 0], p1: [50, 30] }, meta(ops, "beside it")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 20, operation: "join", targets: ["Box"] }, meta(ops, "longer")));
    must(chamfer(ops, { edges: [e], distance: 1 }));
    expectClose(volume(ops), 50 * 30 * 20 - 50 / 2);
  });

  /** Joins a block standing on XY to the box. */
  const join = (ops: PilotCadOps, p0: [number, number], p1: [number, number], height = 20) => {
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a block")));
    must(ops.sketch.rectangleTwoPoint({ p0, p1 }, meta(ops, "its outline")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: height, operation: "join", targets: ["Box"] }, meta(ops, "joined")));
  };
  const slot = (ops: PilotCadOps, from: number, to: number) => cut(ops, () => ops.sketch.rectangleTwoPoint({ p0: [from, 0], p1: [to, 5] }, meta(ops, "a slot")), 20);

  it.each([
    ["a short piece that a join made longer", 75, 25, 35, 65],
    ["a long one beside a narrow slot", 100, 30, 32, 98],
  ])("cuts both pieces when one is %s", (_, length, from, to, left) => {
    const { ops, base } = boxed();
    const e = edge(ops, base, "top", "side:l1");
    join(ops, [40, 0], [length, 30]);
    slot(ops, from, to);
    const before = volume(ops);
    expect(must(chamfer(ops, { edges: [e], distance: 1 })).evaluation.status).toBe("ok");
    expectClose(volume(ops), before - left / 2);
  });

  it.each([
    ["at its end", 0, 8, 32],
    ["over most of its first half", 0, 15, 25],
    ["in its first half", 10, 16, 24],
  ])("leaves the corner a taller block in front makes %s alone", (_, from, to, left) => {
    const { ops, base } = boxed();
    const e = edge(ops, base, "top", "side:l1");
    join(ops, [from, -10], [to, 0], 30);
    const before = volume(ops);
    const r = must(chamfer(ops, { edges: [e], distance: 1 }));
    expect(r.evaluation).toMatchObject({ status: "ok" });
    // In the first half both pieces beside the block are cut.
    expectClose(volume(ops), before - (left + (from > 0 ? from : 0)) / 2);
  });

  it("refuses an edge a wall now stands along", () => {
    const { ops, base } = boxed();
    const e = edge(ops, base, "top", "side:l1");
    join(ops, [0, -10], [40, 0], 30);
    const r = must(chamfer(ops, { edges: [e], distance: 1 }));
    expect(r.evaluation.status).toBe("failed");
    expect(JSON.stringify(r.evaluation)).toContain("names an edge the body no longer has");
  });

  it("follows an amend to an edge with the same middle, as a cold replay does", () => {
    const { ops, base } = boxed();
    const e = edge(ops, base, "top", "side:l1");
    slot(ops, 5, 10);
    const second = slot(ops, 30, 35);
    const c = must(chamfer(ops, { edges: [e], distance: 1 })).feature!;
    expectClose(volume(ops), 23000 - 30 / 2);
    // The middle piece alone, x = 10 to 30: its middle is the whole edge's.
    const middle = topologyOf(ops, second).edges.find((x) => Math.hypot(x.midpoint[0] - 20, x.midpoint[1], x.midpoint[2] - 20) < 1e-6)!;
    must(ops.amend(c, { edges: [{ step: second, role: middle.role }] }, meta(ops, "only the middle one")));
    expectClose(volume(ops), 23000 - 20 / 2);
    const cold = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((r) => r.entry));
    expectClose(volume(cold), volume(ops));
  });

  it("takes edges two steps name on one body, and refuses edges of two bodies", () => {
    const { ops, base } = boxed();
    const first = must(chamfer(ops, { edges: [edge(ops, base, "top", "side:l1")], distance: 2 })).feature!;
    const bevel = topologyOf(ops, first).edges.find((x) => x.role.includes(":blend(") && (x.role.startsWith("top|") || x.role.endsWith(")|top")))!;
    const before = volume(ops);
    const r = must(chamfer(ops, { edges: [{ step: first, role: bevel.role }, edge(ops, base, "bottom", "side:l3")], distance: 0.2 }));
    expect(r.evaluation.status).toBe("ok");
    // The 135° edge of the bevel loses 0.2² · sin 135° / 2, the square one 0.2² / 2.
    expectClose(volume(ops), before - 40 * 0.02 * (Math.SQRT1_2 + 1));
    const other = box(ops, { p0: [60, 0], p1: [80, 20], name: "Other" }).extrude.feature!;
    expect(refused(chamfer(ops, { edges: [edge(ops, base, "bottom", "side:l3"), edge(ops, other, "top", "side:l1")], distance: 1 }), "BadParams").what).toContain("one body");
  });

  it("refuses an edge that is gone, though another one crosses the place of its middle", () => {
    const { ops, base } = boxed();
    const e = edge(ops, base, "top", "side:l1");
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a block in front")));
    must(ops.sketch.rectangleTwoPoint({ p0: [0, -10], p1: [40, 0] }, meta(ops, "10 mm")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 20, operation: "join", targets: ["Box"] }, meta(ops, "forward")));
    cut(ops, () => ops.sketch.rectangleTwoPoint({ p0: [0, -10], p1: [20, 30] }, meta(ops, "the left half")), 20);
    const before = volume(ops);
    const r = must(chamfer(ops, { edges: [e], distance: 1 }));
    expect(r.evaluation.status).toBe("failed");
    expect(JSON.stringify(r.evaluation)).toContain("names an edge the body no longer has");
    expectClose(volume(ops), before);
  });
});

describe("solid.chamfer in the timeline", () => {
  it("switches its size through amends, and undo and redo restore it", () => {
    const { ops, base } = boxed();
    const e = edge(ops, base, "top", "side:l1");
    const c = must(chamfer(ops, { edges: [e], distance: 2, distance2: 5 })).feature!;
    refused(ops.amend(c, { angle: 30 }, meta(ops, "both sizes")), "BadParams");
    must(ops.amend(c, { distance2: null, angle: 45 }, meta(ops, "by angle")));
    expectClose(volume(ops), BOX_V - 80);
    must(ops.undo(meta(ops, "back")));
    expectClose(volume(ops), BOX_V - 200);
    must(ops.redo(meta(ops, "again")));
    expectClose(volume(ops), BOX_V - 80);
    must(ops.retract(c, meta(ops, "no chamfer")));
    expectClose(volume(ops), BOX_V);
  });

  it("follows its edge when the body under it changes, and later steps use its bevel's edges", () => {
    const { ops, base } = boxed();
    const e = edge(ops, base, "top", "side:l1");
    const c = must(chamfer(ops, { edges: [e], distance: 4 })).feature!;
    const bevel = `${c}:blend(${e.role})`;
    const f = must(ops.solid.fillet({ edges: [edge(ops, c, "top", bevel)], radius: 1 }, meta(ops, "soften the bevel")));
    expect(f.evaluation.status).toBe("ok");
    must(ops.amend(base, { distance: 30 }, meta(ops, "taller")));
    expect(ops.getState().steps.every((s) => s.status === "ok")).toBe(true);
    expect(volume(ops)!).toBeLessThan(40 * 30 * 30 - 320);
    must(ops.amend(c, { edges: [edge(ops, base, "top", "side:l3")] }, meta(ops, "the other side")));
    expect(ops.getState().steps.find((s) => s.stepId === f.feature)!.status).toBe("conflict");
  });

  it("chamfers a filleted body and fillets a chamfered one, by edges of either", () => {
    const { ops, base } = boxed();
    const f = must(ops.solid.fillet({ edges: [edge(ops, base, "side:l1", "side:l2")], radius: 5 }, meta(ops, "round"))).feature!;
    const c = must(chamfer(ops, { edges: [edge(ops, base, "bottom", "side:l3")], distance: 1 })).feature!;
    expectClose(volume(ops), BOX_V - 20 - 20 * (25 - (Math.PI * 25) / 4));
    expect(must(ops.solid.fillet({ edges: [edge(ops, c, "side:l3", "side:l4")], radius: 2 }, meta(ops, "round"))).evaluation.status).toBe("ok");
    expect(f).not.toBe(c);
  });

  it("cuts what is left of an edge an earlier chamfer shortened, named by the step that made it", () => {
    const { ops, base } = boxed();
    // 6 mm off the corner between l1 and l2 leaves 34 of the 40 mm along the top of l1.
    must(chamfer(ops, { edges: [edge(ops, base, "side:l1", "side:l2")], distance: 6 }));
    const before = BOX_V - (6 * 6 * 20) / 2;
    expectClose(volume(ops), before);
    must(chamfer(ops, { edges: [edge(ops, base, "top", "side:l1")], distance: 1, distance2: 2 }));
    // The bevel's section slides along the edge to where the corner's 45 degree face cuts it: at depth y the edge is y
    // longer, so the end adds the integral of y (2 - 2y) for y from 0 to 1.
    expectClose(volume(ops), before - (1 * 2 * 34) / 2 - 1 / 3);
  });

  it("asks for an edge that is gone, and takes the one a rebind names", () => {
    const { ops, base } = boxed();
    const first = edge(ops, base, "top", "side:l1"), third = edge(ops, base, "top", "side:l3");
    const a = must(chamfer(ops, { edges: [first], distance: 4 })).feature!;
    const b = must(chamfer(ops, { edges: [edge(ops, a, "top", `${a}:blend(${first.role})`)], distance: 0.5 })).feature!;
    must(ops.amend(a, { edges: [third] }, meta(ops, "the other side")));
    const conflict = ops.getState().conflicts.find((c) => c.ownerStep === b)!;
    must(ops.resolve(conflict.conflictKey, { rebind: edge(ops, a, "top", `${a}:blend(${third.role})`) }, meta(ops, "its edge now")));
    expect(ops.getState().steps.find((s) => s.stepId === b)!.status).toBe("ok");
  });

  it("keeps an index pick on the edge it named, and never builds on itself", () => {
    const { ops, base } = boxed();
    const index = topologyOf(ops, base).edges.find((x) => x.role === edge(ops, base, "top", "side:l1").role)!.index;
    const c = must(chamfer(ops, { edges: [{ step: base, index }], distance: 2, distance2: 5 })).feature!;
    expect(ops.foldedSteps().find((s) => s.stepId === c)!.picks).toEqual([edge(ops, base, "top", "side:l1")]);
    refused(ops.amend(c, { edges: { all: c } }, meta(ops, "on itself")), "BadParams");
  });

  it("replays from its log to the same body", () => {
    const { ops, base } = boxed();
    must(chamfer(ops, { edges: { all: base }, distance: 1, angle: 40 }));
    const again = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry));
    expectClose(volume(again), volume(ops)!);
    expect(again.getState().steps.at(-1)!.topology!.faces.map((f) => f.role)).toEqual(ops.getState().steps.at(-1)!.topology!.faces.map((f) => f.role));
  });
});

describe("the face the first distance is along", () => {
  const names = ["a", "b", "c", "d"];
  const role = (k: number) => names[k]!;
  const e = (faces: [number, number], up: [number, number] = [0, 0], picked = true): ChainEdge => ({ faces, up, picked });

  it("is the one that leans up more, by the chain's first picked edge that says", () => {
    expect(firstFaces([[e([0, 1], [0, 1])]], false, role)).toEqual([{ edge: 0, face: 1 }]);
    expect(firstFaces([[e([0, 1], [0, 1])]], true, role)).toEqual([{ edge: 0, face: 0 }]);
    expect(firstFaces([[e([0, 1], [0, 1], false), e([1, 2], [0, 0]), e([2, 3], [1, 0])]], false, role)).toEqual([{ edge: 2, face: 2 }]);
  });

  it("goes by name in a tie, and stays on one side of the faces tied edges share", () => {
    // The four upright edges of a box: a|b, b|c, c|d, d|a.
    const ring = [[e([0, 1])], [e([1, 2])], [e([2, 3])], [e([3, 0])]];
    const faces = firstFaces(ring, false, role).map((x) => x.face);
    expect(faces[0]).toBe(0);
    expect(firstFaces([[e([1, 0])]], false, role)[0]!.face).toBe(0);
    expect(firstFaces(ring, true, role).map((x) => x.face)).toEqual(ring.map((c, k) => c[0]!.faces.find((f) => f !== faces[k])));
    // Every face is the first face of both its edges, or of neither.
    names.forEach((_, f) => expect(new Set(ring.flatMap((c, k) => (c[0]!.faces.includes(f) ? [faces[k] === f] : []))).size).toBe(1));
  });

  it("does so on a box: opposite sides are 2 mm in, the others 5", () => {
    const { ops, base } = boxed();
    const upright = [["side:l1", "side:l2"], ["side:l2", "side:l3"], ["side:l3", "side:l4"], ["side:l1", "side:l4"]].map(([a, b]) => edge(ops, base, a!, b!)) as EntityRef[];
    const r = must(chamfer(ops, { edges: upright, distance: 2, distance2: 5 }));
    expectClose(volume(ops), BOX_V - 4 * 5 * 20);
    const top = topologyOf(ops, r.feature!).edges.filter((x) => x.role.includes("top") && x.role.includes("blend("));
    // Every bevel runs 2 along x (l1 and l3 come first) and 5 along y.
    for (const x of top) expectClose([Math.min(x.midpoint[0], 40 - x.midpoint[0]), Math.min(x.midpoint[1], 30 - x.midpoint[1])], [1, 2.5]);
  });
});
