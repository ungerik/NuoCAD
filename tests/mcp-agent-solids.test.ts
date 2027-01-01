// The solid commands of docs/plans/2027-01-01-shared-agent-operations.md through the agents' own tools: pressing and pulling
// faces, rounds and edges, a fillet made a chamfer and back, and the handles of a surface loft. The wedge and the cut corner
// have files of their own (primitives.test.ts, vertex-chamfer.test.ts).
// Expected values are upstream's (crates/engine/src/cmd/edit_tests.rs, face_tests.rs, schema/features_tests.rs at
// ca999a7d371d45aae4e5380d6d927442a1d949fd) or worked out by hand.

import { beforeEach, describe, expect, it } from "vitest";
import { readProject } from "../src/project/container.js";
import { fromBase64 } from "../src/util/base64.js";
import { agentClient, reopened, type AgentClient } from "./agent-client.js";
import { expectClose } from "./support.js";

let a: AgentClient;
beforeEach(() => {
  a = agentClient();
});
const volume = async (body: string) => (await a.measure(body))["volume_mm3"] as number;
const at = (step: string, role: string) => ({ step, role });
const box = async (params: Record<string, unknown> = {}) => (await a.run("solid.box", { length: 40, width: 30, height: 20, name: "Block", ...params }))["feature"] as string;
/** A body's edge by its middle. */
const edge = async (body: string, mid: number[]) => {
  const found = ((await a.read("model.edges", { body }))["edges"] as any[]).find((e) => mid.every((v, k) => Math.abs(e.mid[k] - v) < 1e-6));
  return found!.edge;
};
const faces = async (body: string) => ((await a.read("model.faces", { body }))["faces"] as any[]).map((f) => f.face.role as string);

describe("solid.press_pull: solid.offset_face, solid.fillet and timeline.edit by what is pulled", () => {
  it("pulls a flat face straight out and pushes it in, as upstream's extrude of it", async () => {
    const b = await box({ length: 10, width: 10, height: 10 });
    const out = (await a.run("solid.offset_face", { faces: [at(b, "+z")], distance: 5, sides: "straight" }))["feature"] as string;
    expectClose(await volume("Block"), 1500, 1e-6);
    await a.good("amend", { step_id: out, params: { distance: -5 }, intent: "in", expected_revision: await a.revision() });
    expectClose(await volume("Block"), 500, 1e-6);
    await a.run("edit.undo", {});
    expectClose(await volume("Block"), 1500, 1e-6);
    // The face keeps its name, so what comes after goes on with it.
    await a.run("solid.offset_face", { faces: [at(out, "+z")], distance: "2 mm", sides: "straight" });
    expectClose(await volume("Block"), 1700, 1e-6);
  });

  it("raises square walls where the neighbours slant, and lets them slant on when told to follow", async () => {
    const wedge = (await a.run("solid.wedge", { length: 20, width: 10, height: 30, top_x_min: 0, top_x_max: 20, top_z_min: 0, top_z_max: 10, name: "Ramp" }))["feature"] as string;
    const whole = await volume("Ramp");
    expectClose(whole, 20 * 10 * 20, 1e-6);
    await a.run("solid.offset_face", { faces: [at(wedge, "+y")], distance: 1, sides: "straight" });
    // The far face, 20 × 10 mm, straight on.
    expectClose((await volume("Ramp")) - whole, 200, 1e-6);
    await a.run("edit.undo", {});
    // Followed: the slope goes on falling 2 mm for each mm, so the face is 8 mm high at its new place.
    await a.run("solid.offset_face", { faces: [at(wedge, "+y")], distance: 1 });
    expectClose((await volume("Ramp")) - whole, 180, 1e-6);
  });

  it("pulls a round face along its normal, and refuses straight sides there", async () => {
    const c = (await a.run("solid.cylinder", { diameter: 10, height: 10, name: "Pin" }))["feature"] as string;
    const e = await a.refused("solid.offset_face", { faces: [at(c, "side")], distance: 1, sides: "straight" });
    expect(JSON.stringify(e)).toMatch(/curved/);
    await a.run("solid.offset_face", { faces: [at(c, "side")], distance: 1 });
    expectClose(await volume("Pin"), Math.PI * 36 * 10, 1e-6);
  });

  it("rounds an edge, and a pulled round face changes the fillet it came from", async () => {
    await box();
    const fillet = (await a.run("solid.fillet", { edges: [await edge("Block", [20, 0, 20])], radius: 2 }))["feature"] as string;
    const removed = (r: number) => 24000 - (1 - Math.PI / 4) * r * r * 40;
    expectClose(await volume("Block"), removed(2), 1e-5);
    // The role of the round face says which step to edit.
    const round = (await faces("Block")).find((f) => f.includes("blend("))!;
    expect(round.split(":blend(")[0]).toBe(fillet);
    await a.run("timeline.edit", { edits: [{ feature: fillet, set: { radius: 4 } }] });
    expectClose(await volume("Block"), removed(4), 1e-5);
    expect(((await a.good("get_state"))["steps"] as any[] | undefined)?.length ?? 2).toBe(2);
  });
});

describe("solid.convert_blend", () => {
  const FILLET = 24000 - (9 - Math.PI * 9 / 4) * 40, CHAMFER = 24000 - 0.5 * 9 * 40;
  const blended = async () => {
    await a.run("parameters.add", { name: "edge_r", expression: "3 mm" });
    await box();
    const fillet = (await a.run("solid.fillet", { edges: [await edge("Block", [20, 0, 20])], radius: "edge_r" }))["feature"] as string;
    await a.run("solid.box", { length: 10, width: 10, height: 10, corner: [60, 0, 0], name: "After" });
    return fillet;
  };
  const definition = async (feature: string) => (await a.read("timeline.inspect", { features: [feature] }))["features"][0];

  it("makes a fillet a chamfer where it stands and back, with its expression, and one undo takes it back", async () => {
    const fillet = await blended(), was = await definition(fillet);
    expectClose(await volume("Block"), FILLET, 1e-5);
    const r = await a.run("solid.convert_blend", { features: [fillet], to: "chamfer" });
    expect(r["converted"]).toEqual([{ feature: fillet, name: was.name, from: "fillet", to: "chamfer", size: "edge_r" }]);
    expect(r["warnings"] ?? []).toEqual([]);
    expectClose(await volume("Block"), CHAMFER, 1e-5);
    const now = await definition(fillet);
    expect(now).toMatchObject({ feature: fillet, name: was.name, position: was.position, command: "solid.chamfer", definition: { distance: "edge_r", edges: was.definition.edges } });
    expect(now.definition).not.toHaveProperty("radius");
    // The size goes on following its parameter.
    await a.run("parameters.change", { name: "edge_r", expression: "4 mm" });
    expectClose(await volume("Block"), 24000 - 0.5 * 16 * 40, 1e-5);
    await a.run("edit.undo", {});
    await a.run("edit.undo", {});
    expectClose(await volume("Block"), FILLET, 1e-5);
    expect((await definition(fillet)).definition).toEqual(was.definition);
    // Without `to` it is the other one each time.
    expect((await a.run("solid.convert_blend", { features: [was.name] }))["converted"][0].to).toBe("chamfer");
    expect((await a.run("solid.convert_blend", { features: [was.name] }))["converted"][0].to).toBe("fillet");
    expectClose(await volume("Block"), FILLET, 1e-5);
    expect((await definition(fillet)).definition).toEqual(was.definition);
  });

  it("opens again after the converted one was changed, to another value and through another command's own", async () => {
    const fillet = await blended();
    await a.run("solid.convert_blend", { features: [fillet] });
    await a.run("timeline.edit", { edits: [{ feature: fillet, set: { distance: 5 } }] });
    expectClose(await volume("Block"), 24000 - 0.5 * 25 * 40, 1e-5);
    const again = (await reopened(a)).getState().bodies.find((b) => b.name === "Block")!;
    expectClose(again.measures.volume_mm3, 24000 - 0.5 * 25 * 40, 1e-5);
  });

  it("keeps the faces later features stand on, and converts several as one change", async () => {
    const fillet = await blended(), round = (await faces("Block")).find((f) => f.startsWith(`${fillet}:blend(`))!;
    const second = (await a.run("solid.chamfer", { edges: [await edge("After", [65, 0, 10])], distance: 2 }))["feature"] as string;
    const moved = (await a.run("face.delete", { faces: [at(fillet, round)] }))["feature"] as string;
    expectClose(await volume("Block"), 24000, 1e-5);
    const names = async () => (await a.read("timeline.inspect", {}))["features"].map((f: any) => f.name), called = await names();
    const r = await a.run("solid.convert_blend", { features: [fillet, second] });
    expect(await names()).toEqual(called);
    expect(r["converted"].map((x: any) => x.to)).toEqual(["chamfer", "fillet"]);
    expectClose(await volume("Block"), 24000, 1e-5);
    expectClose(await volume("After"), 1000 - (1 - Math.PI / 4) * 4 * 10, 1e-5);
    expect((await definition(moved)).status).toBe("ok");
    await a.run("edit.undo", {});
    expect([(await definition(fillet)).command, (await definition(second)).command]).toEqual(["solid.fillet", "solid.chamfer"]);
  });

  it("goes into a package as it stands, under the same names", async () => {
    const fillet = await blended();
    await a.run("solid.fillet", { edges: [await edge("After", [65, 0, 10])], radius: 1 });
    await a.run("solid.convert_blend", { features: [fillet] });
    const names = async (of: AgentClient) => (await of.read("timeline.inspect", {}))["features"].map((f: any) => [f.name, f.command]), was = await names(a);
    const packed = (await a.read("file.package", {}))["nuocad"] as string, other = agentClient();
    other.runtime.handle({ kind: "open", log: (readProject(fromBase64(packed)) as { project: { log: string } }).project.log });
    expect(await names(other)).toEqual(was);
    expectClose((await other.measure("Block"))["volume_mm3"] as number, CHAMFER, 1e-5);
  });

  it.each([["distance2", { distance2: 5 }], ["angle", { angle: 30 }], ["flip", { distance2: 5, flip: true }]] as const)("goes into a package with what only a chamfer has: %s", async (_what, set) => {
    const fillet = await blended();
    await a.run("solid.convert_blend", { features: [fillet] });
    await a.run("timeline.edit", { edits: [{ feature: fillet, set }] });
    const was = await definition(fillet), size = await volume("Block");
    const packed = (await a.read("file.package", {}))["nuocad"] as string, other = agentClient();
    expect(other.runtime.handle({ kind: "open", log: (readProject(fromBase64(packed)) as { project: { log: string } }).project.log })).toMatchObject({ ok: true });
    expect((await other.read("timeline.inspect", { features: [fillet] }))["features"][0]).toMatchObject({ name: was.name, command: "solid.chamfer", definition: was.definition });
    expectClose((await other.measure("Block"))["volume_mm3"] as number, size, 1e-9);
  });

  it("goes into a package under its name as a full round too, and so do the ones after it", async () => {
    await box();
    const top = (await a.run("solid.chamfer", { edges: [await edge("Block", [20, 0, 20])], distance: 1 }))["feature"] as string;
    await a.run("solid.box", { length: 10, width: 10, height: 10, corner: [60, 0, 0], name: "After" });
    await a.run("solid.fillet", { edges: [await edge("After", [65, 0, 10])], radius: 1 });
    await a.run("solid.convert_blend", { features: [top] });
    const block = (await a.read("timeline.inspect", { features: [top] }))["features"][0].definition.edges[0].step;
    await a.run("timeline.edit", { edits: [{ feature: top, definition: { type: "full_round", faces: ["-y", "+z", "+y"].map((role) => ({ step: block, role })) } }] });
    const names = async (of: AgentClient) => (await of.read("timeline.inspect", {}))["features"].map((f: any) => [f.name, f.command, f.status]), was = await names(a);
    expect(was).toEqual(expect.arrayContaining([["Chamfer1", "solid.fillet", "ok"], ["Fillet1", "solid.fillet", "ok"]]));
    const packed = (await a.read("file.package", {}))["nuocad"] as string, other = agentClient();
    other.runtime.handle({ kind: "open", log: (readProject(fromBase64(packed)) as { project: { log: string } }).project.log });
    expect(await names(other)).toEqual(was);
    // A name that was given is not counted on to a later one.
    await other.run("solid.box", { length: 10, width: 10, height: 10, corner: [90, 0, 0], name: "Later" });
    const later = ((await other.read("model.edges", { body: "Later" }))["edges"] as any[])[0].edge;
    await other.run("solid.chamfer", { edges: [later], distance: 1 });
    expect((await names(other)).map((n: string[]) => n[0]!).filter((n: string) => n.startsWith("Chamfer"))).toEqual(["Chamfer1", "Chamfer2"]);
  });

  it("refuses what has no counterpart, and leaves the design as it was", async () => {
    const fillet = await blended(), mid = await edge("After", [65, 0, 10]);
    const angled = (await a.run("solid.chamfer", { edges: [mid], distance: 2, angle: 30 }))["feature"] as string;
    const two = (await a.run("solid.chamfer", { edges: [await edge("After", [65, 10, 10])], distance: 1, distance2: 2 }))["feature"] as string;
    const second = (await a.read("timeline.inspect", {}))["features"].find((f: any) => f.command === "solid.box" && f.bodies?.includes("After")).feature;
    const log = await a.log();
    for (const [params, said] of [
      [{ features: [fillet], to: "fillet" }, /is a fillet already/],
      [{ features: [second] }, /is a solid\.box/],
      [{ features: [angled] }, /no angle/],
      [{ features: [fillet, two] }, /one radius/],
      [{ features: [fillet, fillet] }, /once/],
      [{ features: ["nope"] }, /nope|no feature/],
    ] as const) expect(JSON.stringify(await a.refused("solid.convert_blend", params as never))).toMatch(said);
    expect(await a.log()).toBe(log);
    const stale = await a.bad("execute", { id: "solid.convert_blend", params: { features: [fillet] }, intent: "late", expected_revision: 1 });
    expect(stale["code"]).toBe("Conflict");
    // What the refusal says to do first works.
    await a.run("timeline.edit", { edits: [{ feature: two, set: { distance2: null } }] });
    expect((await a.run("solid.convert_blend", { features: [two] }))["converted"][0].to).toBe("fillet");
  });
});

describe("surface.loft.handles: solid.loft.handles of a surface loft", () => {
  /** Upstream's two zig-zags, drawn in upright planes: four lines each, 20 mm apart. */
  const zigzag = async (y: number, heights: number[], name: string) => {
    const sketch = (await a.run("sketch.create", { plane: { origin: [0, y, 0], x_dir: [1, 0, 0], y_dir: [0, 0, 1] }, name }))["feature"] as string;
    await a.run("sketch.line", { points: heights.map((h, k) => [10 * k, h]) });
    await a.run("sketch.finish", {});
    return sketch;
  };

  it("pairs the corners of open sections and gives the line through a place asked for", async () => {
    const A = await zigzag(0, [0, 2, 0, 2, 0], "A"), B = await zigzag(20, [0, 2, 0, 2, 0], "B");
    const curves = async (sketch: string) => ((await a.read("sketch.inspect", { sketch }))["curves"] as any[]).map((c) => c.id);
    const loft = (await a.run("surface.loft", { sections: [{ sketch: A, curves: await curves(A) }, { sketch: B, curves: await curves(B) }], name: "Sheet" }))["feature"] as string;
    const log = await a.log(), r = await a.read("solid.loft.handles", { feature: loft, between: 0 });
    expect(r["sections"].map((s: any) => s.curves.length)).toEqual([4, 4]);
    const xs = (r["lines"] as any[]).map((l) => l.points.map((p: any) => p.at[0]));
    // Upstream pairs the inner corners at x = 10, 20 and 30; the sheet's two ends come with them here.
    for (const x of [0, 10, 20, 30, 40]) expect(xs.some((p) => p.every((v: number) => Math.abs(v - x) < 1e-6)), JSON.stringify(xs)).toBe(true);
    expect(xs).toHaveLength(5);
    const third = r["sections"][0].curves[2].curve, asked = (await a.read("solid.loft.handles", { feature: "Sheet", between: 0, through: [{ section: 0, curve: third, fraction: 0.5 }] }))["lines"].find((l: any) => l.kind === "asked");
    expectClose(asked.points[0].at, [25, 0, 1], 1e-6);
    expectClose(asked.points[1].at, [25, 20, 1], 1e-6);
    expect(await a.log()).toBe(log);
    expect(JSON.stringify(await a.unread("solid.loft.handles", { feature: A }))).toMatch(/a loft/);
  });
});
