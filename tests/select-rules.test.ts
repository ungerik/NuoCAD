// The select commands (src/view/selectRules.ts; upstream crates/engine/src/cmd/edit.rs and edit_tests.rs at 0b976da3),
// called as an agent with no app open calls them: through the `view` tool of a headless server. The counts are
// upstream's own, on the same bodies.

import { describe, expect, it } from "vitest";
import { callTool, type ToolResult } from "../src/mcp/tool.js";
import { viewTools } from "../src/mcp/view.js";
import { toolContext } from "../src/mcp/context.js";
import type { EdgesResult } from "../src/ops/commands/inspect.edges.js";
import { CadRuntime } from "../src/runtime/runtime.js";
import { headlessViewEndpoint, snapshotOf } from "../src/view/headless.js";
import { boundaryWalks } from "../src/view/selectRules.js";
import type { OpResult } from "../src/ops/cadops.js";
import type { Vec3 } from "../src/kernel/types.js";
import { kernel, must, solver } from "./support.js";

type Item = { kind: string; body: string; index: number; ref: { step: string; role: string } | null };

/** A design with its agent tools: `make` runs a command, `select` a select command, `picked` what is selected. */
function design() {
  const runtime = new CadRuntime(kernel, solver);
  const ctx = toolContext(runtime);
  const endpoint = headlessViewEndpoint(() => snapshotOf(ctx));
  const tools = viewTools(endpoint);
  const call = (id: string, params: Record<string, unknown> = {}): Promise<ToolResult> => callTool(tools, "view", { id, params }, ctx);
  return {
    ctx,
    async make(id: string, params: Record<string, unknown>): Promise<OpResult> {
      const s = must(await ctx.state());
      return must(await ctx.execute(id, params, { intent: id, expectedRevision: s.revision, operationId: `op${s.revision}` }));
    },
    async select(id: string, params: Record<string, unknown> = {}): Promise<{ selected: number; [k: string]: unknown }> {
      const r = await call(id, params);
      if (r.isError) throw new Error(r.text);
      return r.structured as { selected: number };
    },
    async refused(id: string, params: Record<string, unknown> = {}): Promise<string> {
      const before = await endpoint.selection();
      const r = await call(id, params);
      expect(r.isError, `${id} ${JSON.stringify(params)}`).toBe(true);
      expect(await endpoint.selection()).toEqual(before);
      return (r.structured as { error: { what: string } }).error.what;
    },
    picked: async (): Promise<Item[]> => (await endpoint.selection()).items as unknown as Item[],
    edges: async (body: string): Promise<EdgesResult> => must(await ctx.read("inspect.edges", { body })).value as EdgesResult,
    revision: async () => must(await ctx.state()).revision,
    /** The middle of each selected edge. */
    async middles(): Promise<Vec3[]> {
      const snap = await snapshotOf(ctx);
      return ((await endpoint.selection()).items as unknown as Item[]).map((x) => snap.meshes[snap.bodies.find((b) => b.name === x.body)!.meshId]!.edges[x.index]!.midpoint);
    },
  };
}

const boxAt = (corner: Vec3, [length, width, height]: Vec3, name: string) => ({ corner, length, width, height, name });
/** Rounds the edge at `point` of the body there, picked as an agent picks it: the selected edge's reference goes to the
 *  command. The selection is put back. */
async function round(d: ReturnType<typeof design>, point: Vec3, radius: number, body = "Block"): Promise<void> {
  const had = await d.picked();
  await d.select("select.set", { items: [{ type: "edge", body, point }] });
  const { ref } = (await d.picked())[0]!;
  await d.select("select.set", { items: had });
  await d.make("solid.fillet", { edges: [ref], radius });
}

const three = async () => {
  const d = design();
  for (const [name, x] of [["A", 0], ["B", 20], ["C", 40]] as const) await d.make("solid.box", boxAt([x, 0, 0], [10, 10, 10], name));
  return d;
};

describe("inspect.edges", () => {
  it("tells a box's edges, faces and loops", async () => {
    const d = design();
    await d.make("solid.box", boxAt([0, 0, 0], [20, 10, 5], "Block"));
    const e = await d.edges("Block");
    expect([e.closed, e.mesh, e.edges.length, e.faces.length]).toEqual([true, false, 12, 6]);
    for (const x of e.edges) {
      expect(x.faces).toHaveLength(2);
      expect(x.line).not.toBeNull();
      expect(x.turn_deg).toBeCloseTo(90, 9);
      expect(x.convex).toBe(true);
    }
    for (const f of e.faces) {
      expect(f.flat).toBe(true);
      expect(f.loops.map((l) => l.length)).toEqual([4]);
      // Each edge of the loop shares a corner with the next: they run round it.
      f.loops[0]!.forEach((k, i, l) => {
        const [a, b] = [e.edges[k]!.line!, e.edges[l[(i + 1) % l.length]!]!.line!];
        expect(a.some((p) => b.some((q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < 1e-9))).toBe(true);
      });
    }
  });

  it("counts a cylinder wall's seam twice in its loop, and no turn there", async () => {
    const d = design();
    await d.make("solid.cylinder", { radius: 5, height: 10, base: [0, 0, 0], axis: "Z", name: "Pin" });
    const e = await d.edges("Pin");
    const wall = e.faces.find((f) => !f.flat)!;
    const seam = e.edges.findIndex((x) => x.line !== null);
    expect(wall.loops).toHaveLength(1);
    expect(wall.loops[0]!.filter((k) => k === seam)).toHaveLength(2);
    // Rim, seam, rim, seam: each rim stands between the two uses of the seam.
    expect(wall.loops[0]!.map((k) => k === seam)).toEqual(wall.loops[0]![0] === seam ? [true, false, true, false] : [false, true, false, true]);
    expect(e.edges[seam]).toMatchObject({ faces: [e.faces.indexOf(wall)], turn_deg: null, convex: null });
  });
});

describe("select.set", () => {
  it("takes upstream's items, the references of the other view commands, and what selection.get lists", async () => {
    const d = await three();
    expect(await d.select("select.set", { items: [{ type: "body", name: "A" }] })).toEqual({ selected: 1 });
    expect(await d.select("select.set", { items: ["B"], add: true })).toEqual({ selected: 2 });
    // The same item twice is one item.
    expect(await d.select("select.set", { items: ["B", { type: "body", name: "B" }], add: true })).toEqual({ selected: 2 });
    await d.select("select.set", { items: [{ type: "edge", body: "A", point: [5, 0, 0] }, { type: "face", body: "B", point: [20, 5, 5] }] });
    const [edge, face] = await d.picked();
    expect([edge!.kind, face!.kind]).toEqual(["edge", "face"]);
    expect((await d.middles())[0]).toEqual([5, 0, 0]);
    await d.select("select.set", { items: [face!.ref] });
    expect(await d.picked()).toEqual([face]);
    await d.select("select.set", { items: [edge, face] });
    expect(await d.picked()).toEqual([edge, face]);
    expect(await d.select("select.clear")).toEqual({ selected: 0 });
  });

  it("takes construction planes, axes and points by step id or name, by reference and as selection.get lists them", async () => {
    const d = design();
    const plane = (await d.make("construct.plane.offset", { base: "XY", offset: 5, name: "Deck" })).feature;
    const axis = (await d.make("construct.axis.two_points", { a: { point: [0, 0, 0] }, b: { point: [1, 0, 0] }, name: "Bore" })).feature;
    const point = (await d.make("construct.point.vertex", { point: { point: [1, 2, 3] }, name: "Hub" })).feature;
    await d.select("select.set", { items: [{ type: "plane", step: plane }, { type: "axis", name: "Bore" }, { type: "point", name: "Hub" }] });
    const listed = (await d.picked()) as unknown as Record<string, unknown>[];
    expect(listed).toMatchObject([
      { kind: "plane", label: "Deck", step: plane, visible: true },
      { kind: "axis", label: "Bore", step: axis, visible: true },
      { kind: "point", label: "Hub", step: point, visible: true },
    ]);
    for (const items of [listed, listed.map((i) => i["ref"]), ["Deck", { axis: "Bore" }, { construct_point: "Hub" }], [{ type: "plane", name: "Deck" }, { type: "axis", step: axis }, { type: "construction_point", name: "Hub" }]]) {
      await d.select("select.clear");
      expect(await d.select("select.set", { items })).toEqual({ selected: 3 });
      expect(await d.picked()).toEqual(listed);
    }
    await d.select("select.set", { items: [{ type: "axis", name: "X" }] });
    expect(await d.picked()).toMatchObject([{ kind: "axis", name: "X" }]);
    expect(await d.refused("select.set", { items: [{ type: "axis", name: "Hub" }] })).toContain("no axis `Hub`");
    expect(await d.refused("select.set", { items: [{ type: "point", step: axis }] })).toContain(`no point \`${axis}\``);
  });

  it("takes the regions, curves and points of a finished sketch, and one placement of a component", async () => {
    const d = design();
    const sketch = (await d.make("sketch.create", { plane: "XY", name: "Outline" })).feature;
    await d.make("sketch.rectangle.two_point", { p0: [0, 0], p1: [20, 10] });
    await d.make("sketch.finish", {});
    const curve = { sketch, curve: "l1" }, region = { type: "profile", sketch, index: 0 };
    await d.select("select.set", { items: [curve, region, { type: "external_sketch_point", sketch, id: "p1" }] });
    const [c, r, p] = (await d.picked()) as unknown as Record<string, unknown>[];
    expect(c).toMatchObject({ kind: "sketch_curve", id: "l1", sketch, sketch_name: "Outline", entity: "line", ref: curve });
    expect(r).toMatchObject({ kind: "profile", sketch, index: 0, sketch_name: "Outline" });
    expect(r!["area_mm2"]).toBeCloseTo(200, 6);
    expect(p).toMatchObject({ kind: "sketch_point", ref: { sketch, point: "p1" } });
    // What selection.get lists names the same things again.
    expect(await d.select("select.set", { items: [c, r, p] })).toEqual({ selected: 3 });
    expect(await d.picked()).toEqual([c, r, p]);
    expect(await d.refused("select.set", { items: [{ ...region, index: 1 }] })).toContain("has no profile 1");
    expect(await d.refused("select.set", { items: [{ sketch, curve: "l9" }] })).toContain("has no curve `l9`");
    // A picture's label names a curve or a point by {sketch, id}: that part, not the whole sketch.
    expect(await d.select("select.set", { items: [{ sketch, id: "l1" }, { sketch, id: "p1" }] })).toEqual({ selected: 2 });
    expect(await d.picked()).toEqual([c, p]);
    expect(await d.refused("select.set", { items: [{ sketch, id: "l9" }] })).toContain("has no curve `l9`");
    // The region a selection names is the profile Extrude takes.
    await d.make("solid.extrude", { sketch, profiles: [r!["profile"]], distance: 5 });

    await d.make("component.create", { name: "Bracket", activate: true });
    await d.make("solid.box", boxAt([40, 0, 0], [10, 10, 10], "Cube"));
    const copy = (await d.make("occurrence.copy", { component: "Bracket", translate: [0, 40, 0] })).feature;
    await d.select("select.set", { items: [{ type: "occurrence", path: [copy] }] });
    expect(await d.picked()).toMatchObject([{ kind: "occurrence", path: [copy], name: "Bracket:2", grounded: false, bodies: ["Cube"] }]);
    expect(await d.refused("select.set", { items: [{ type: "occurrence", path: ["s99"] }] })).toContain("no component stands at `s99`");
  });

  it("finds a face again by its reference, and a profile by its curves, after the design numbered them anew", async () => {
    const d = await three();
    await d.select("select.set", { items: [{ type: "edge", body: "A", point: [5, 10, 10] }] });
    const [edge] = await d.picked();
    await round(d, [5, 0, 0], 1, "A");
    await d.select("select.set", { items: [edge] });
    expect((await d.middles())[0]).toEqual([5, 10, 10]);
    // The edge the fillet took is gone, whatever has its number now.
    const e = design();
    await e.make("solid.box", boxAt([0, 0, 0], [10, 10, 10], "A"));
    await e.select("select.set", { items: [{ type: "edge", body: "A", point: [5, 0, 0] }] });
    const [gone] = await e.picked();
    await round(e, [5, 0, 0], 1, "A");
    expect(await e.refused("select.set", { items: [gone] })).toContain("is gone");

    const sketch = (await e.make("sketch.create", { plane: "XY" })).feature;
    await e.make("sketch.rectangle.two_point", { p0: [20, 0], p1: [30, 10] });
    await e.make("sketch.finish", {});
    await e.select("select.set", { items: [{ type: "profile", sketch, index: 0 }] });
    const [profile] = (await e.picked()) as unknown as Record<string, unknown>[];
    expect(await e.select("select.set", { items: [{ ...profile, index: 7 }] })).toEqual({ selected: 1 });
    expect(await e.picked()).toEqual([profile]);
    expect(await e.refused("select.set", { items: [{ ...profile, profile: { curves: ["l8", "l9"] } }] })).toContain("is gone");
  });

  it("takes a 3D curve of the open sketch", async () => {
    const d = design();
    await d.make("sketch.create", { plane: "XY" });
    await d.make("sketch.options", { sketch_3d: true });
    await d.make("sketch.line3d", { points: [[0, 0, 5], [10, 0, 5]] });
    const id = (await snapshotOf(d.ctx)).sketches[0]!.wires![0]!.id;
    expect(await d.select("select.set", { items: [{ type: "sketch_curve", id }] })).toEqual({ selected: 1 });
  });

  it("refuses what is not there, and leaves the selection as it was", async () => {
    const d = await three();
    await d.select("select.set", { items: ["A"] });
    expect(await d.refused("select.set", { items: ["B", { type: "body", name: "Z" }] })).toContain("no body `Z`");
    expect(await d.refused("select.set", { items: [{ type: "edge", body: "A", index: 12 }] })).toContain("no edge of `A` at the given index or point");
    expect(await d.refused("select.set", { items: [{ type: "face", body: "A", point: [50, 50, 50] }] })).toContain("no face of `A`");
    expect(await d.refused("select.set", { items: [{ type: "face", body: "A" }] })).toContain("needs an index or a finite point");
    expect(await d.refused("select.set", { items: Array(10_001).fill("A") })).toContain("too many items");
    await d.refused("select.clear", { all: true });
  });

  it("keeps the selection through a change to another body, and drops the faces of a changed one", async () => {
    const d = await three();
    await d.select("select.set", { items: [{ type: "face", body: "A", index: 0 }, { type: "face", body: "B", index: 0 }, "C"] });
    await round(d, [5, 0, 0], 1, "A");
    expect((await d.picked()).map((x) => [x.kind, x.body])).toEqual([["face", "B"], ["body", "C"]]);
  });
});

describe("select.all and select.invert", () => {
  it("take every body, or the open sketch's own geometry", async () => {
    const d = await three();
    const revision = await d.revision();
    expect(await d.select("select.all")).toEqual({ selected: 3 });
    expect(await d.revision()).toBe(revision);
    await d.make("sketch.create", { plane: "XY" });
    await d.make("sketch.rectangle.two_point", { p0: [0, 0], p1: [10, 5] });
    expect(await d.select("select.all")).toEqual({ selected: 4 });
    expect((await d.picked()).every((x) => x.kind === "sketch_curve")).toBe(true);
  });

  // Upstream select_invert_swaps_each_kind_within_its_body_and_keeps_history.
  it("swap each kind inside its body", async () => {
    const d = await three();
    const faces = async (body: string) => (await d.picked()).filter((x) => x.kind === "face" && x.body === body).map((x) => x.index);
    await d.select("select.set", { items: [{ type: "face", body: "A", index: 0 }, { type: "face", body: "A", index: 3 }] });
    expect(await d.select("select.invert")).toEqual({ selected: 4 });
    expect(await faces("A")).toEqual([1, 2, 4, 5]);
    await d.select("select.invert");
    expect(await faces("A")).toEqual([0, 3]);
    await d.select("select.set", { items: [{ type: "edge", body: "B", index: 5 }] });
    expect(await d.select("select.invert")).toEqual({ selected: 11 });
    await d.select("select.set", { items: ["A"] });
    await d.select("select.invert");
    expect((await d.picked()).map((x) => x.body)).toEqual(["B", "C"]);
    // A body with a face of it selected is where the faces invert; other items stay.
    await d.select("select.set", { items: ["A", { type: "face", body: "A", index: 2 }, { type: "axis", name: "X" }] });
    await d.select("select.invert");
    expect(await faces("A")).toEqual([0, 1, 3, 4, 5]);
    expect((await d.picked()).map((x) => x.kind)).toEqual(["axis", "face", "face", "face", "face", "face"]);
    await d.select("select.set", { items: [{ type: "axis", name: "X" }] });
    expect(await d.refused("select.invert")).toContain("select faces, edges or bodies to invert");
  });
});

describe("select.sharp_edges", () => {
  // Upstream select_sharp_edges_takes_creases_over_the_angle_and_never_a_rounds_tangent_edges.
  it("takes creases over the angle, and never a round's tangent edges", async () => {
    const d = design();
    await d.make("solid.box", boxAt([0, 0, 0], [20, 20, 20], "Block"));
    await round(d, [20, 10, 20], 4);
    for (const params of [{ angle_deg: 30 }, { angle_deg: 89, body: "Block" }, {}]) expect(await d.select("select.sharp_edges", params)).toEqual({ selected: 13 });
    for (const [x, , z] of await d.middles()) expect([[16, 20], [20, 16]].some(([a, b]) => Math.abs(x - a!) < 1e-6 && Math.abs(z - b!) < 1e-6)).toBe(false);
    expect(await d.select("select.sharp_edges", { angle_deg: 91 })).toEqual({ selected: 0 });
    await d.select("select.set", { items: ["Block"] });
    expect(await d.select("select.sharp_edges", { angle_deg: 45, add: true })).toEqual({ selected: 14 });
    // A surface body is not searched, and refused by name.
    const { feature: square } = await d.make("sketch.create", { plane: "XY" });
    await d.make("sketch.rectangle.two_point", { p0: [40, 0], p1: [50, 10] });
    await d.make("sketch.finish", {});
    await d.make("surface.extrude", { sketch: square, distance: 10, name: "Tube" });
    expect(await d.select("select.sharp_edges")).toEqual({ selected: 13 });
    expect(await d.refused("select.sharp_edges", { body: "Tube" })).toContain("is a surface body");
    for (const p of [{ angle_deg: 0 }, { angle_deg: 180 }, { angle_deg: "30" }, { body: "missing" }, { extra: 1 }, { convexity: "round" }]) await d.refused("select.sharp_edges", p);
  });

  // Upstream select_sharp_edges_takes_the_outward_corners_or_the_inward_ones.
  it("takes the outward corners or the inward ones", async () => {
    const d = design();
    await d.make("solid.box", boxAt([0, 0, 0], [40, 20, 10], "Block"));
    await d.make("solid.box", { corner: [0, 0, 10], length: 20, width: 20, height: 10, operation: "join", targets: ["Block"] });
    expect(await d.select("select.sharp_edges")).toEqual({ selected: 18 });
    expect(await d.select("select.sharp_edges", { convexity: "convex" })).toEqual({ selected: 17 });
    expect(await d.select("select.sharp_edges", { convexity: "concave" })).toEqual({ selected: 1 });
    const [m] = await d.middles();
    expect([m![0], m![2]]).toEqual([20, 10]);
  });

  // Upstream select_sharp_edges_tells_the_rim_of_a_bore_from_the_foot_of_a_boss.
  it("tells the rim of a bore from the foot of a boss", async () => {
    const d = design();
    await d.make("solid.cylinder", { radius: 10, height: 10, base: [0, 0, 0], axis: "Z", name: "Slug" });
    await d.make("solid.cylinder", { radius: 2, height: 10, base: [5, 0, 0], axis: "Z", operation: "cut", targets: ["Slug"] });
    await d.make("solid.cylinder", { radius: 3, height: 5, base: [-4, 0, 10], axis: "Z", operation: "join", targets: ["Slug"] });
    const on = ([x, y, z]: Vec3, cx: number, r: number, at: number) => Math.abs(Math.hypot(x - cx, y) - r) < 1e-6 && Math.abs(z - at) < 1e-6;
    const all = await d.select("select.sharp_edges");
    const convex = await d.select("select.sharp_edges", { convexity: "convex" });
    const outward = await d.middles();
    for (const [cx, r, at] of [[5, 2, 10], [5, 2, 0], [-4, 3, 15]] as const) expect(outward.some((p) => on(p, cx, r, at))).toBe(true);
    const concave = await d.select("select.sharp_edges", { convexity: "concave" });
    const inward = await d.middles();
    expect(inward.length).toBeGreaterThan(0);
    expect(inward.every((p) => on(p, -4, 3, 10))).toBe(true);
    expect(convex.selected + concave.selected).toBe(all.selected);
    expect(concave).not.toHaveProperty("unclassified");
  });
});

describe("select.parallel_edges", () => {
  // Upstream select_parallel_edges_takes_a_box_edges_four_parallels_and_refuses_a_curved_edge.
  it("takes a box edge's parallels and refuses a curved edge", async () => {
    const d = design();
    await d.make("solid.box", boxAt([0, 0, 0], [20, 10, 5], "Block"));
    await round(d, [0, 5, 5], 1);
    await d.select("select.set", { items: [{ type: "edge", body: "Block", point: [10, 0, 0] }] });
    expect(await d.select("select.parallel_edges")).toEqual({ selected: 4 });
    for (const [, y, z] of await d.middles()) expect([0, 10].includes(y) && [0, 5].includes(z)).toBe(true);
    // Along y: the box's four, less the rounded one, plus the round's two tangent lines.
    await d.select("select.set", { items: [{ type: "edge", body: "Block", point: [20, 5, 0] }] });
    expect(await d.select("select.parallel_edges")).toEqual({ selected: 5 });
    const h = Math.SQRT1_2;
    await d.select("select.set", { items: [{ type: "edge", body: "Block", point: [1 - h, 0, 4 + h] }] });
    const arc = (await d.picked())[0]!.index;
    expect(await d.refused("select.parallel_edges")).toContain(`edge ${arc} of \`Block\` is not straight`);
    expect(await d.refused("select.parallel_edges", { body: "Block", edge: 99 })).toContain("`Block` has no edge 99");
    await d.select("select.set", { items: ["Block"] });
    expect(await d.refused("select.parallel_edges")).toContain("select a straight edge, or name a `body` and an `edge`");
    expect(await d.refused("select.parallel_edges", { edge: 0 })).toContain("name the `body` the edge is on");
  });
});

/** A 40 × 20 × 5 plate with two holes through it. */
async function plate() {
  const d = design();
  await d.make("solid.box", boxAt([0, 0, 0], [40, 20, 5], "Plate"));
  for (const x of [10, 30]) await d.make("solid.cylinder", { radius: 3, height: 5, base: [x, 10, 0], axis: "Z", operation: "cut", targets: ["Plate"] });
  const face = async (point: Vec3) => {
    await d.select("select.set", { items: [{ type: "face", body: "Plate", point }] });
    return (await d.picked())[0]!.index;
  };
  return { ...d, top: await face([20, 1, 5]), front: await face([20, 0, 2]) };
}

describe("select.edge_loop and select.boundary", () => {
  it("takes the loop of the flat face with several loops, or of the face named", async () => {
    const d = await plate();
    await d.select("select.set", { items: [{ type: "edge", body: "Plate", point: [20, 0, 5] }] });
    const r = await d.select("select.edge_loop");
    expect(r).toMatchObject({ selected: 4, face: d.top });
    for (const [, , z] of await d.middles()) expect(z).toBe(5);
    const edge = (r["edges"] as number[])[0]!;
    await d.select("select.set", { items: [{ type: "edge", body: "Plate", point: [20, 0, 5] }] });
    expect(await d.select("select.edge_loop", { body: "Plate", edge: (await d.picked())[0]!.index, face: d.front, add: true })).toMatchObject({ selected: 4, face: d.front });
    expect(await d.refused("select.edge_loop", { body: "Plate" })).toContain("give body and edge together");
    expect(await d.refused("select.edge_loop", { body: "Plate", edge, face: 99 })).toContain("is not one of edge");
    expect(await d.refused("select.edge_loop", { body: "Plate", edge: 999 })).toContain("no edge 999 of `Plate`");
    await d.select("select.clear");
    expect(await d.refused("select.edge_loop")).toContain("select an edge, or give body and edge");
  });

  it("takes a face set's outer edges, with holes its inner ones too", async () => {
    const d = await plate();
    expect(await d.select("select.boundary", { body: "Plate", faces: [d.top] })).toMatchObject({ selected: 4, loops: 1, holes_left: 2 });
    expect(await d.select("select.boundary", { body: "Plate", faces: [d.top], holes: true })).toMatchObject({ selected: 6, loops: 3, holes_left: 0 });
    // Two faces that share an edge: it is inside the set.
    await d.select("select.set", { items: [d.top, d.front].map((index) => ({ type: "face", body: "Plate", index })) });
    expect(await d.select("select.boundary")).toMatchObject({ selected: 6, loops: 1, holes_left: 2, body: "Plate" });
    expect(await d.refused("select.boundary", { body: "Plate" })).toContain("`Plate` has no free edges");
    expect(await d.refused("select.boundary", { faces: [0] })).toContain("give body with faces");
    expect(await d.refused("select.boundary", { body: "Plate", faces: [] })).toContain("faces is empty");
    expect(await d.refused("select.boundary", { body: "Plate", faces: [99] })).toContain("no face 99 of `Plate`");
  });

  it("gives a surface body's free edges", async () => {
    const d = design();
    const { feature: square } = await d.make("sketch.create", { plane: "XY" });
    await d.make("sketch.rectangle.two_point", { p0: [0, 0], p1: [10, 10] });
    await d.make("sketch.finish", {});
    await d.make("surface.extrude", { sketch: square, distance: 10, name: "Tube" });
    await d.select("select.set", { items: ["Tube"] });
    expect(await d.select("select.boundary")).toMatchObject({ selected: 8, loops: 2 });
  });

  it("walks two loops that only meet in a corner as two", () => {
    // Two triangles, edges 0 1 2 and 3 4 5, sharing no edge.
    const faces = [{ flat: true, loops: [[0, 1, 2]] }, { flat: true, loops: [[3, 4, 5]] }];
    expect(boundaryWalks({ faces }, [0, 1]).walks).toEqual([[0, 1, 2], [3, 4, 5]]);
    // Sharing edge 2: one walk round both.
    expect(boundaryWalks({ faces: [faces[0]!, { flat: true, loops: [[2, 3, 4]] }] }, [0, 1]).walks).toEqual([[0, 1, 3, 4]]);
  });
});

describe("select.same_look", () => {
  // Upstream select_same_look_uses_resolved_looks_without_document_history_edits_and_refuses_hostile_input.
  it("takes the bodies that show a body's or a face's look", async () => {
    const d = await three();
    await d.make("appearance.assign", { bodies: ["A", "B"], appearance: "ABS - Red" });
    await d.make("appearance.assign", { bodies: ["C"], appearance: "ABS - Blue" });
    await d.make("appearance.assign", { body: "C", faces: [[40, 5, 5]], appearance: "ABS - Red" });
    expect(await d.select("select.same_look", { body: "A" })).toEqual({ selected: 3 });
    await d.select("select.set", { items: [{ type: "face", body: "C", point: [40, 5, 5] }] });
    expect(await d.select("select.same_look")).toEqual({ selected: 3 });
    expect(await d.select("select.same_look", { body: "C" })).toEqual({ selected: 1 });
    expect(await d.refused("select.same_look", { body: "missing" })).toContain("unknown object");
    expect(await d.refused("select.same_look", { body: "A", face: 6 })).toContain("unknown face");
    await d.select("select.clear");
    expect(await d.refused("select.same_look")).toContain("select an object or face");
  });
});
