// A reference an agent or the user holds, looked up in the design after its body changed (src/view/names.ts): a face is
// named by the last step that changed its body, so the view follows it by its name in full through a chamfer, a fillet, a
// cut, a join, an undo and a rename. What it finds is checked by place: the same plane at the same height, and never a
// neighbour, a copy's face or another body's.

import { describe, expect, it } from "vitest";
import { repickAll, resolveInScene, type Picked } from "../src/mcp/app/scene.js";
import { toolContext } from "../src/mcp/context.js";
import type { OpCall, Snapshot } from "../src/runtime/protocol.js";
import { CadRuntime } from "../src/runtime/runtime.js";
import { lightRefs } from "../src/view/answers.js";
import { fullName, namesBefore } from "../src/view/names.js";
import { resolveRef, type Found } from "../src/view/refs.js";
import { sceneOfSnapshot } from "../src/view/scene.js";
import { scenePayload } from "../src/view/scenePayload.js";
import { kernel, solver } from "./support.js";

type Ref = { step: string; role?: string; index?: number };

/** A plate 40 × 30 × 12 and what the tests do to it. */
async function plate() {
  const runtime = new CadRuntime(kernel, solver);
  runtime.handle({ kind: "new" });
  const ctx = toolContext(runtime);
  const change = async (f: () => ReturnType<typeof ctx.execute>): Promise<string> => {
    await ctx.state(); // the revision the change is decided on
    const r = await f();
    if (!r.ok) throw new Error(r.error.what);
    return r.value.feature ?? "";
  };
  const run = (id: string, params: Record<string, unknown>) => change(() => ctx.execute(id, params, ctx.meta(id)));
  const mutate = (call: OpCall) => change(() => ctx.mutate(call, ctx.meta(call.op)));
  const box = async (p0: number[], p1: number[], extrude: Record<string, unknown>) => {
    await run("sketch.create", { plane: "XY" });
    await run("sketch.rectangle.two_point", { p0, p1 });
    await run("sketch.finish", {});
    return run("solid.extrude", extrude);
  };
  const step = await box([0, 0], [40, 30], { distance: 12, name: "Plate" });
  const snap = async (): Promise<Snapshot> => {
    // As a client of its own each time, so every mesh is sent.
    const s = runtime.handle({ kind: "snapshot" }, runtime.connect());
    if (s.kind !== "snapshot") throw new Error("no snapshot");
    return s.snapshot;
  };
  /** What `ref` finds in the app's view and in the chat's, which must agree. */
  const find = async (ref: Ref): Promise<Found[]> => {
    const s = sceneOfSnapshot(await snap());
    const found = resolveRef(ref, s);
    expect(resolveInScene(ref, scenePayload(s))).toEqual(found);
    return found;
  };
  /** The body and centre of the one face `ref` finds, as [body, x, y, z] in whole tenths of mm; null when it finds none. */
  const face = async (ref: Ref) => {
    const [f, ...more] = await find(ref);
    expect(more).toEqual([]);
    if (!f) return null;
    if (f.kind !== "face") throw new Error(`a ${f.kind}`);
    const s = await snap(), b = s.bodies.find((x) => x.name === f.body)!;
    return [f.body, ...s.meshes[b.meshId]!.faces[f.index]!.center.map((x) => Math.round(x * 10) / 10)];
  };
  return { step, run, mutate, box, snap, find, face };
}

describe("a face an older reference names", () => {
  it("is found after a chamfer, a join, a fillet and a cut of its body, and after each is undone", async () => {
    const d = await plate();
    const top = { step: d.step, role: "top" };
    expect(await d.face(top)).toEqual(["Plate", 20, 15, 12]);
    await d.run("solid.chamfer", { edges: [{ step: d.step, role: "bottom|side:l1" }], distance: 2 });
    expect(await d.face(top)).toEqual(["Plate", 20, 15, 12]);
    // Held after the chamfer: named by it, and then by the join with the extrude's step in front.
    const chamfered = (await d.snap()).bodies[0]!.faces.find((f) => f.ref?.role === "top")!.ref as Ref;
    expect(chamfered.step).not.toBe(d.step);
    await d.box([10, 10], [20, 20], { distance: 25, operation: "join" });
    const joined = (await d.snap()).bodies[0]!.faces.find((f) => f.ref?.role === `${d.step}:top`)!.ref as Ref;
    const after = await d.face(top);
    expect(after?.[3]).toBe(12);
    expect(await d.face(chamfered)).toEqual(after);
    await d.run("solid.fillet", { edges: [{ step: d.step, role: "side:l3|top" }], radius: 1 });
    await d.box([30, 5], [35, 10], { distance: 30, operation: "cut" });
    for (const ref of [top, chamfered, joined]) expect((await d.face(ref))?.[3]).toBe(12);
    // The extrudes' sketches stay: an undo takes the last change back, until only the plate is left.
    for (let i = 0; (await d.snap()).bodies[0]!.step !== d.step && i < 20; i++) {
      await d.mutate({ op: "undo" });
      for (const ref of [top, chamfered, joined]) expect((await d.face(ref))?.[3]).toBe(12);
    }
    expect(await d.face(joined)).toEqual(["Plate", 20, 15, 12]);
  });

  it("is found for each face of the body, and none is taken for another", async () => {
    const d = await plate();
    const before = (await d.snap()).bodies[0]!.faces.map((f) => f.ref as Ref);
    const at = await Promise.all(before.map((r) => d.face(r)));
    await d.box([10, 10], [20, 20], { distance: 25, operation: "join" });
    const after = await Promise.all(before.map((r) => d.face(r)));
    // The boss stands on the plate from its bottom up: the sides are where they were, top and bottom at their height.
    before.forEach((r, i) => expect([r.role, after[i]?.[0], after[i]?.[3]]).toEqual([r.role, "Plate", at[i]![3]]));
    expect(new Set(after.map((x) => JSON.stringify(x))).size).toBe(before.length);
  });

  it("is found on the body that took its own in, and again when that is undone", async () => {
    const d = await plate();
    const pin = await d.box([60, 10], [70, 20], { distance: 30, name: "Pin" });
    const top = { step: pin, role: "top" };
    expect(await d.face(top)).toEqual(["Pin", 65, 15, 30]);
    const bridge = await d.box([30, 12], [62, 18], { distance: 5, operation: "join" });
    expect((await d.snap()).bodies.map((b) => b.name)).toEqual(["Plate"]);
    expect(await d.face(top)).toEqual(["Plate", 65, 15, 30]);
    await d.mutate({ op: "retract", stepId: bridge });
    expect(await d.face(top)).toEqual(["Pin", 65, 15, 30]);
  });

  it("is found on the last body when the one that took its own in was taken in too", async () => {
    const d = await plate();
    const post = await d.box([60, 10], [70, 20], { distance: 30, name: "Post" });
    const top = { step: post, role: "top" };
    // The pin takes the post in, and the plate the pin.
    await d.box([80, 10], [90, 20], { distance: 20, name: "Pin" });
    await d.run("solid.combine", { target: "Pin", tools: ["Post"], operation: "join" });
    expect(await d.face(top)).toEqual(["Pin", 65, 15, 30]);
    await d.run("solid.combine", { target: "Plate", tools: ["Pin"], operation: "join" });
    expect((await d.snap()).bodies.map((b) => b.name)).toEqual(["Plate"]);
    expect(await d.face(top)).toEqual(["Plate", 65, 15, 30]);
  });

  it("stays on its own body: not on a copy, and not on another body with a face of the same name", async () => {
    const d = await plate();
    const other = await d.box([60, 0], [80, 20], { distance: 12, name: "Other" });
    await d.run("solid.move", { bodies: ["Plate"], translate: [0, 100, 0], copy: true });
    await d.run("solid.chamfer", { edges: [{ step: d.step, role: "bottom|side:l1" }], distance: 2 });
    expect((await d.snap()).bodies).toHaveLength(3);
    expect(await d.face({ step: d.step, role: "top" })).toEqual(["Plate", 20, 15, 12]);
    expect(await d.face({ step: other, role: "top" })).toEqual(["Other", 70, 10, 12]);
    // Its body gone, it names nothing, whatever else has a top.
    await d.mutate({ op: "retract", stepId: other });
    expect(await d.face({ step: other, role: "top" })).toBeNull();
  });

  it("is found after its body was renamed and changed", async () => {
    const d = await plate();
    await d.mutate({ op: "amend", stepId: d.step, params: { name: "Base" } });
    await d.run("solid.chamfer", { edges: [{ step: d.step, role: "bottom|side:l1" }], distance: 2 });
    expect(await d.face({ step: d.step, role: "top" })).toEqual(["Base", 20, 15, 12]);
  });

  it("finds nothing once a later step cut it away", async () => {
    const d = await plate();
    // Everything above 8 mm goes, and the plate's top with it.
    await d.run("sketch.create", { plane: { origin: [0, 0, 8], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } });
    await d.run("sketch.rectangle.two_point", { p0: [-5, -5], p1: [45, 35] });
    await d.run("sketch.finish", {});
    await d.run("solid.extrude", { distance: 20, operation: "cut" });
    expect(await d.face({ step: d.step, role: "top" })).toBeNull();
    expect((await d.face({ step: d.step, role: "bottom" }))?.[3]).toBe(0);
  });

  it("is every piece a slot left of it, and a piece is found as itself", async () => {
    const d = await plate();
    const side = { step: d.step, role: "side:l1" }, top = { step: d.step, role: "top" };
    // A slot right across the top: two pieces of it, and of the side it runs out of.
    await d.run("sketch.create", { plane: { origin: [0, 0, 6], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } });
    await d.run("sketch.rectangle.two_point", { p0: [15, -5], p1: [20, 35] });
    await d.run("sketch.finish", {});
    await d.run("solid.extrude", { distance: 20, operation: "cut" });
    expect(await d.find(top)).toHaveLength(2);
    expect(await d.find(side)).toHaveLength(1);
    const pieces = (await d.snap()).bodies[0]!.faces.filter((f) => /:top(#2)?$/.test(f.ref?.role ?? "")).map((f) => f.ref as Ref);
    expect(pieces.map((p) => p.role!.replace(`${d.step}:`, "")).sort()).toEqual(["top", "top#2"]);
    const at = await Promise.all(pieces.map((p) => d.face(p)));
    expect(at.map((x) => x![1]).sort()).toEqual([30, 7.5].sort());
    // A change elsewhere names both anew: each is still the piece it was, not the other.
    await d.run("solid.chamfer", { edges: [{ step: d.step, role: "bottom|side:l1" }], distance: 1 });
    expect((await d.snap()).bodies[0]!.faces.some((f) => f.ref?.step === pieces[0]!.step)).toBe(false);
    expect(await Promise.all(pieces.map((p) => d.face(p)))).toEqual(at);
    expect(await d.find(top)).toHaveLength(2);
  });

  it("is still found when the other piece of its name is cut away", async () => {
    const d = await plate();
    const cutAbove6 = async (p0: number[], p1: number[]) => {
      await d.run("sketch.create", { plane: { origin: [0, 0, 6], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } });
      await d.run("sketch.rectangle.two_point", { p0, p1 });
      await d.run("sketch.finish", {});
      await d.run("solid.extrude", { distance: 20, operation: "cut" });
    };
    await cutAbove6([15, -5], [20, 35]);
    const second = (await d.snap()).bodies[0]!.faces.find((f) => f.ref?.role === `${d.step}:top#2`)!.ref as Ref;
    const at = await d.face(second);
    expect(at).not.toBeNull();
    // The first piece goes, whichever side it is on, and the second keeps its number though nothing shares its name now.
    await cutAbove6(at![1] === 30 ? [-5, -5] : [19, -5], at![1] === 30 ? [16, 35] : [45, 35]);
    expect(await d.face(second)).toEqual(at);
  });

  it("finds an edge and a corner the same way", async () => {
    const d = await plate();
    const s = await d.snap();
    const edge = { step: d.step, role: "side:l3|top" };
    const corner = s.bodies[0]!.vertices!.find((v) => v.point[0] === 40 && v.point[1] === 30 && v.point[2] === 12)!.ref as Ref;
    await d.box([10, 10], [20, 20], { distance: 25, operation: "join" });
    expect(await d.find(edge)).toMatchObject([{ kind: "edge", body: "Plate" }]);
    const [v] = await d.find(corner);
    const now = await d.snap();
    expect(v?.kind === "vertex" && now.bodies[0]!.vertices![v.index]!.point.map((x) => Math.round(x))).toEqual([40, 30, 12]);
  });
});

describe("what is lit by its name", () => {
  /** What view.highlight of `refs` lights now, and what the marks it keeps name whenever it is asked. */
  async function light(d: Awaited<ReturnType<typeof plate>>, refs: unknown[]) {
    const { kept } = lightRefs(refs, sceneOfSnapshot(await d.snap()));
    return async () => {
      const s = sceneOfSnapshot(await d.snap());
      return kept.flatMap((r) => resolveRef(r, s));
    };
  }
  const name = (d: Awaited<ReturnType<typeof plate>>, step: string, to: string) => d.mutate({ op: "amend", stepId: step, params: { name: to } });

  it("stays lit when the body is renamed, changed and named back", async () => {
    const d = await plate();
    for (const ref of ["Plate", { body: "Plate" }]) {
      const lit = await light(d, [ref]);
      expect(await lit()).toEqual([{ kind: "body", body: "Plate" }]);
      await name(d, d.step, "Base");
      expect(await lit()).toEqual([{ kind: "body", body: "Base" }]);
      await d.run("solid.chamfer", { edges: [{ step: d.step, role: "bottom|side:l1" }], distance: 2 });
      expect(await lit()).toEqual([{ kind: "body", body: "Base" }]);
      await d.mutate({ op: "undo" });
      await d.mutate({ op: "undo" });
      expect(await lit()).toEqual([{ kind: "body", body: "Plate" }]);
    }
  });

  it("does not move to another body that takes the name", async () => {
    const d = await plate();
    const lit = await light(d, ["Plate"]);
    await name(d, d.step, "Base");
    const other = await d.box([60, 0], [80, 20], { distance: 12, name: "Plate" });
    expect(await lit()).toEqual([{ kind: "body", body: "Base" }]);
    // Changed by one step together, neither is taken for the other.
    await d.run("solid.move", { bodies: ["Plate", "Base"], translate: [0, 0, 5] });
    expect(await lit()).toEqual([{ kind: "body", body: "Base" }]);
    expect(await (await light(d, ["Plate"]))()).toEqual([{ kind: "body", body: "Plate" }]);
    expect(other).not.toBe(d.step);
  });

  it("goes dark with its body, not on to the one that took it in, and is lit again when that is undone", async () => {
    const d = await plate();
    await d.box([60, 10], [70, 20], { distance: 30, name: "Pin" });
    const lit = await light(d, ["Pin"]);
    const bridge = await d.box([30, 12], [62, 18], { distance: 5, operation: "join" });
    expect(await lit()).toEqual([]);
    await d.mutate({ op: "retract", stepId: bridge });
    expect(await lit()).toEqual([{ kind: "body", body: "Pin" }]);
  });

  it("stays lit when a construction plane is renamed", async () => {
    const d = await plate();
    const plane = await d.run("construct.plane.offset", { base: "XY", offset: 40, name: "Lid" });
    for (const ref of ["Lid", { plane: "Lid" }]) {
      const lit = await light(d, [ref]);
      await name(d, plane, "Cover");
      expect(await lit()).toEqual([{ kind: "cplane", step: plane }]);
      await d.mutate({ op: "undo" });
    }
  });
});

describe("a construction plane that was lit", () => {
  it("does not move to another plane called as its step was", async () => {
    const d = await plate();
    const plane = await d.run("construct.plane.offset", { base: "XY", offset: 40, name: "Lid" });
    const { kept } = lightRefs(["Lid"], sceneOfSnapshot(await d.snap()));
    const lit = async () => {
      const s = sceneOfSnapshot(await d.snap());
      return kept.flatMap((r) => resolveRef(r, s));
    };
    expect(await lit()).toEqual([{ kind: "cplane", step: plane }]);
    await d.mutate({ op: "undo" });
    await d.run("construct.plane.offset", { base: "XY", offset: 20, name: plane });
    expect(await lit()).toEqual([]);
  });
});

describe("a face cut into pieces", () => {
  /** A slot right across the plate, `depth` deep, from x0 to x1. */
  const slot = async (d: Awaited<ReturnType<typeof plate>>, x0: number, x1: number, depth = 6) => {
    await d.run("sketch.create", { plane: { origin: [0, 0, 12 - depth], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } });
    await d.run("sketch.rectangle.two_point", { p0: [x0, -5], p1: [x1, 45] });
    await d.run("sketch.finish", {});
    return d.run("solid.extrude", { distance: 20, operation: "cut" });
  };
  /** The x of the centre of every face `ref` finds, from the left. */
  const xs = async (d: Awaited<ReturnType<typeof plate>>, ref: Ref) => {
    const s = await d.snap();
    return (await d.find(ref)).map((f) => (f.kind === "face" ? Math.round(s.meshes[s.bodies.find((b) => b.name === f.body)!.meshId]!.faces[f.index]!.center[0] * 10) / 10 : NaN)).sort((a, b) => a - b);
  };
  /** The refs of the pieces of the plate's top, from the left. */
  const pieces = async (d: Awaited<ReturnType<typeof plate>>) => {
    const s = await d.snap(), mesh = s.meshes[s.bodies[0]!.meshId]!;
    return s.bodies[0]!.faces.map((f, i) => ({ ref: f.ref as Ref, at: mesh.faces[i]!.center })).filter((f) => Math.abs(f.at[2] - 12) < 1e-6).sort((a, b) => a.at[0] - b.at[0]).map((f) => f.ref);
  };

  it("is every piece of it after further cuts and a move, and each piece what was left of that one", async () => {
    const d = await plate();
    const top = { step: d.step, role: "top" };
    await slot(d, 15, 20);
    const [left, right] = await pieces(d);
    expect([await xs(d, left!), await xs(d, right!)]).toEqual([[7.5], [30]]);
    await slot(d, 25, 30);
    expect(await xs(d, top)).toEqual([7.5, 22.5, 35]);
    expect([await xs(d, left!), await xs(d, right!)]).toEqual([[7.5], [22.5, 35]]);
    const middle = (await pieces(d))[1]!;
    await d.run("solid.move", { bodies: ["Plate"], translate: [100, 0, 0] });
    expect([await xs(d, left!), await xs(d, right!), await xs(d, middle)]).toEqual([[107.5], [122.5, 135], [122.5]]);
    // Cut once more after the move, and all undone again.
    await slot(d, 104, 106);
    expect([await xs(d, left!), await xs(d, right!), await xs(d, top)]).toEqual([[102, 110.5], [122.5, 135], [102, 110.5, 122.5, 135]]);
    for (let i = 0; (await d.snap()).bodies[0]!.step !== d.step && i < 30; i++) await d.mutate({ op: "undo" });
    // The refs name pieces of steps that are undone: the one face again.
    for (const ref of [top, left!, right!, middle]) expect(await xs(d, ref)).toEqual([20]);
  });

  it("is not a piece of its neighbour that took its number", async () => {
    const d = await plate();
    await slot(d, 15, 20);
    const [left, right] = await pieces(d);
    const second = left!.role!.endsWith("#2") ? left! : right!, first = second === left ? right! : left!;
    // The second piece goes and the first is cut in two by one step, which gives a piece of the first the number again.
    const [a, b] = second === right ? [[20, 45], [6, 9]] : [[-5, 15], [28, 31]];
    await d.run("sketch.create", { plane: { origin: [0, 0, 6], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } });
    await d.run("sketch.rectangle.two_point", { p0: [a![0], -5], p1: [a![1], 45] });
    await d.run("sketch.rectangle.two_point", { p0: [b![0], -5], p1: [b![1], 45] });
    await d.run("sketch.finish", {});
    await d.run("solid.extrude", { distance: 20, operation: "cut", profiles: [0, 1] });
    expect((await pieces(d)).map((r) => r.role).sort()).toEqual([`${d.step}:top`, `${d.step}:top#2`]);
    expect(await xs(d, second)).toEqual([]);
    expect(await xs(d, first)).toHaveLength(2);
  });

  /** A highlight of `ref` and a pick of its face, both made now: the x of the centres of what each is on whenever asked. */
  const hold = async (d: Awaited<ReturnType<typeof plate>>, ref: Ref) => {
    const s = await d.snap(), v = sceneOfSnapshot(s), { kept } = lightRefs([ref], v);
    let scene = scenePayload(v);
    let picks: Picked[] = resolveInScene(ref, scene).flatMap((f) => (f.kind === "face" ? [{ kind: f.kind, body: f.body, index: f.index, label: "", ref }] : []));
    return async () => {
      const t = await d.snap(), now = sceneOfSnapshot(t), after = scenePayload(now);
      picks = repickAll(picks, scene, after);
      scene = after;
      const lit = kept.flatMap((r) => resolveRef(r, now, s.built)).flatMap((f) => (f.kind === "face" ? [f] : []));
      return [lit, picks.flatMap((p) => (p.kind === "face" ? [p] : []))].map((list) => list.map((f) => Math.round(t.meshes[t.bodies.find((b) => b.name === f.body)!.meshId]!.faces[f.index]!.center[0] * 10) / 10));
    };
  };

  it("does not become another piece when an earlier cut is taken back or no longer reaches it", async () => {
    const d = await plate();
    const first = await slot(d, 15, 20);
    await slot(d, 26, 30);
    const middle = (await pieces(d))[1]!;
    // The middle is part of the piece on the left then, whose name says no more than that the whole top was cut.
    const taken = await hold(d, middle);
    expect(await taken()).toEqual([[23], [23]]);
    await d.mutate({ op: "retract", stepId: first });
    expect(await taken()).toEqual([[], []]);
    // The cut back again, what was lit is where it was.
    await d.mutate({ op: "undo" });
    expect((await taken())[0]).toEqual([23]);
    const shallow = await hold(d, middle);
    await d.mutate({ op: "amend", stepId: first, params: { distance: 3 } });
    expect(await shallow()).toEqual([[], []]);
  });

  it("does not become another piece of a wall its own step made in pieces, when an earlier cut is taken back", async () => {
    const d = await plate();
    const first = await slot(d, 10, 14);
    await slot(d, 26, 30);
    // A slot along the plate, less deep than the two it crosses, so each of its walls is in three pieces from the start.
    await d.run("sketch.create", { plane: { origin: [0, 0, 8], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } });
    await d.run("sketch.rectangle.two_point", { p0: [-5, 13], p1: [45, 16] });
    await d.run("sketch.finish", {});
    await d.run("solid.extrude", { distance: 20, operation: "cut" });
    const wall = async () => {
      const s = await d.snap(), mesh = s.meshes[s.bodies[0]!.meshId]!;
      return s.bodies[0]!.faces.map((f, i) => ({ ref: f.ref as Ref, at: mesh.faces[i]!.center })).filter((f) => Math.abs(f.at[1] - 13) < 1e-6).sort((a, b) => a.at[0] - b.at[0]);
    };
    const all = await wall();
    expect(all.map((f) => Math.round(f.at[0]))).toEqual([5, 20, 35]);
    const taken = await Promise.all(all.map((f) => hold(d, f.ref)));
    await d.mutate({ op: "retract", stepId: first });
    expect((await wall()).map((f) => Math.round(f.at[0]))).toEqual([13, 35]);
    // Two pieces are left, and no name says which of them each of the three is part of.
    for (const t of taken) expect(await t()).toEqual([[], []]);
    await d.mutate({ op: "undo" });
    expect((await Promise.all(taken.map((t) => t()))).map(([lit]) => lit)).toEqual([[5], [20], [35]]);
  });

  it("is the one face again when the cut is taken back, and stays through an edit that cuts as before", async () => {
    const d = await plate();
    const cut = await slot(d, 15, 20);
    const right = await hold(d, (await pieces(d))[1]!);
    await d.run("solid.chamfer", { edges: [{ step: d.step, role: "bottom|side:l1" }], distance: 2 });
    await d.mutate({ op: "amend", stepId: cut, params: { distance: 25 } });
    expect(await right()).toEqual([[30], [30]]);
    // The whole top as the plate was before the cut; with a step after it, which might have cut the piece away, nothing.
    for (let i = 0; (await d.snap()).bodies[0]!.step !== d.step && i < 30; i++) await d.mutate({ op: "undo" });
    expect(await right()).toEqual([[20], [20]]);
    const lit = await hold(d, { step: d.step, role: "top" });
    await d.run("solid.chamfer", { edges: [{ step: d.step, role: "bottom|side:l1" }], distance: 2 });
    expect((await right())[0]).toEqual([]);
    expect(await lit()).toEqual([[20], [20]]);
  });

  it("goes with its piece, not on to the one that is left, when the cut is taken back or widened", async () => {
    // The right piece held, the cut undone, and that side cut away before the view looks again.
    const undone = await plate();
    await slot(undone, 15, 20);
    const right = await hold(undone, (await pieces(undone))[1]!);
    await undone.mutate({ op: "undo" });
    await slot(undone, 15, 45);
    expect((await pieces(undone)).length).toBe(1);
    expect(await right()).toEqual([[], []]);
    // The cut itself widened over the piece.
    const wider = await plate();
    const [p0, p1] = [[15, -5], [20, 45]];
    await wider.run("sketch.create", { plane: { origin: [0, 0, 6], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } });
    const sketch = await wider.run("sketch.rectangle.two_point", { p0, p1 });
    await wider.run("sketch.finish", {});
    await wider.run("solid.extrude", { distance: 20, operation: "cut" });
    const gone = await hold(wider, (await pieces(wider))[1]!);
    await wider.mutate({ op: "amend", stepId: sketch, params: { p1: [45, 45] } });
    expect(await xs(wider, { step: wider.step, role: "top" })).toEqual([7.5]);
    expect(await gone()).toEqual([[], []]);
    // The middle of two cuts held, the first deleted, and the middle cut away: the right one was never meant.
    const middle = await plate();
    const first = await slot(middle, 10, 14);
    await slot(middle, 26, 30);
    const held = await hold(middle, (await pieces(middle))[1]!);
    await middle.mutate({ op: "retract", stepId: first });
    await slot(middle, -5, 26);
    expect(await xs(middle, { step: middle.step, role: "top" })).toEqual([35]);
    expect(await held()).toEqual([[], []]);
  });

  it("has its edges found with it", async () => {
    const d = await plate();
    const edge = { step: d.step, role: "side:l1|top" };
    const lengthwise = async (ref: Ref) => {
      const s = await d.snap(), mesh = s.meshes[s.bodies[0]!.meshId]!;
      return (await d.find(ref)).map((f) => (f.kind === "edge" ? Math.round(mesh.edges[f.index]!.midpoint[0] * 10) / 10 : NaN)).sort((a, b) => a - b);
    };
    expect(await lengthwise(edge)).toEqual([20]);
    await slot(d, 15, 20);
    expect(await lengthwise(edge)).toEqual([7.5, 30]);
    const s = await d.snap(), mesh = s.meshes[s.bodies[0]!.meshId]!;
    const [k] = (await d.find(edge)).flatMap((f) => (f.kind === "edge" && mesh.edges[f.index]!.midpoint[0] > 20 ? [f.index] : []));
    const right = s.bodies[0]!.edges[k!]!.ref as Ref;
    await slot(d, 25, 30);
    expect([await lengthwise(edge), await lengthwise(right)]).toEqual([[7.5, 22.5, 35], [22.5, 35]]);
    await d.run("solid.move", { bodies: ["Plate"], translate: [100, 0, 0] });
    expect([await lengthwise(edge), await lengthwise(right)]).toEqual([[107.5, 122.5, 135], [122.5, 135]]);
  });

  it("keeps each of its edges when a join makes the pieces one face again", async () => {
    const d = await plate();
    await d.run("sketch.create", { plane: { origin: [0, 0, 6], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } });
    await d.run("sketch.rectangle.two_point", { p0: [-5, 10], p1: [45, 15] });
    await d.run("sketch.finish", {});
    await d.run("solid.extrude", { distance: 20, operation: "cut" });
    // The two rims at x = 40, one of each piece of the top: held as a highlight and as a pick.
    const s = await d.snap(), v = sceneOfSnapshot(s), before = scenePayload(v), mesh = s.meshes[s.bodies[0]!.meshId]!;
    const rims = [5, 22.5].map((y) => mesh.edges.findIndex(({ midpoint: m }) => Math.abs(m[0] - 40) < 1e-6 && Math.abs(m[1] - y) < 1e-6 && Math.abs(m[2] - 12) < 1e-6));
    const held = rims.map((index) => ({ kind: "edge", body: "Plate", index, label: "", ref: before.bodies[0]!.edges[index]!.ref }) as const);
    // A bridge across the slot, away from the rims.
    await d.box([15, 8], [20, 17], { distance: 12, operation: "join" });
    expect(await pieces(d)).toHaveLength(1);
    const t = await d.snap(), now = sceneOfSnapshot(t), after = scenePayload(now);
    const ys = (found: readonly (Found | Picked)[]) => found.map((f) => (f.kind === "edge" ? Math.round(t.meshes[t.bodies[0]!.meshId]!.edges[f.index]!.midpoint[1] * 10) / 10 : NaN));
    expect(held.map((p) => ys(resolveRef(p.ref, now, s.built)))).toEqual([[5], [22.5]]);
    expect(held.map((p) => ys(repickAll([p], before, after)))).toEqual([[5], [22.5]]);
  });

  it("keeps the edges of a body joined into another about the same centre", async () => {
    // A bar across the plate: the top of each, and of both joined, has its centre at (20, 15).
    const d = await plate();
    const across = await d.box([5, -15], [35, 45], { distance: 12, name: "Across" });
    const s = await d.snap(), v = sceneOfSnapshot(s), before = scenePayload(v), body = s.bodies.findIndex((b) => b.name === "Across");
    const mesh = s.meshes[s.bodies[body]!.meshId]!, end = mesh.edges.findIndex(({ midpoint: m }) => Math.abs(m[1] - 45) < 1e-6 && Math.abs(m[2] - 12) < 1e-6);
    const pick: Picked = { kind: "edge", body: "Across", index: end, label: "", ref: before.bodies[body]!.edges[end]!.ref };
    expect(pick.ref).toMatchObject({ step: across });
    await d.run("solid.combine", { target: "Plate", tools: ["Across"], operation: "join" });
    const t = await d.snap(), now = sceneOfSnapshot(t), at = (found: readonly (Found | Picked)[]) => found.map((f) => (f.kind === "edge" ? t.meshes[t.bodies[0]!.meshId]!.edges[f.index]!.midpoint.map(Math.round) : f.kind));
    expect(at(resolveRef(pick.ref, now, s.built))).toEqual([[20, 45, 12]]);
    expect(at(repickAll([pick], before, scenePayload(now)))).toEqual([[20, 45, 12]]);
  });
});

describe("a reference that names a step or a body", () => {
  it("finds a face where an Unstitch took it, and those it left where they were", async () => {
    const d = await plate();
    const refs = ["top", "bottom", "side:l1"].map((role) => ({ step: d.step, role }));
    await d.run("surface.unstitch", { body: "Plate", faces: [{ step: d.step, role: "top" }], name: "Piece" });
    expect(await Promise.all(refs.map((r) => d.face(r)))).toEqual([["Piece", 20, 15, 12], ["Plate", 20, 15, 0], ["Plate", 20, 0, 6]]);
    await d.mutate({ op: "undo" });
    // Every face taken out: the plate is gone.
    await d.run("surface.unstitch", { body: "Plate", name: "Piece" });
    expect(await Promise.all(refs.map((r) => d.face(r)))).toEqual([["Piece", 20, 15, 12], ["Piece", 20, 15, 0], ["Piece", 20, 0, 6]]);
  });

  it("stays on the body its step built, not on the tool a join kept", async () => {
    const d = await plate();
    const pin = await d.box([10, 10], [20, 20], { distance: 30, name: "Pin" });
    const join = await d.run("solid.combine", { target: "Plate", tools: ["Pin"], operation: "join", keep_tools: true });
    expect((await d.snap()).bodies.map((b) => b.name).sort()).toEqual(["Pin", "Plate"]);
    const onPlate = { step: join, role: `${pin}:top` };
    expect(await d.face(onPlate)).toEqual(["Plate", 15, 15, 30]);
    await d.run("solid.move", { bodies: ["Plate"], translate: [50, 0, 0] });
    expect(await d.face(onPlate)).toEqual(["Plate", 65, 15, 30]);
    // The kept tool's own face is the tool's.
    expect(await d.face({ step: pin, role: "top" })).toEqual(["Pin", 15, 15, 30]);
  });

  it("stays on its body when the step is edited to change another too", async () => {
    const d = await plate();
    await d.box([60, 10], [70, 20], { distance: 12, name: "Pin" });
    const move = await d.run("solid.move", { bodies: ["Plate"], translate: [0, 0, 5] });
    const top = { step: move, role: "top" };
    const { built } = await d.snap();
    await d.mutate({ op: "amend", stepId: move, params: { bodies: ["Plate", "Pin"] } });
    const on = async (before?: Snapshot["built"]) => resolveRef(top, sceneOfSnapshot(await d.snap()), before).map((f) => ("body" in f ? f.body : f.kind));
    expect(await on(built)).toEqual(["Plate"]);
    // Given now, it may be of either.
    expect(await on()).toEqual(["Plate", "Pin"]);
    await d.run("solid.chamfer", { edges: [{ step: d.step, role: "bottom|side:l1" }], distance: 2 });
    expect(await on(built)).toEqual(["Plate"]);
    expect(await on()).toEqual(["Plate", "Pin"]);
    expect(await d.find(top)).toHaveLength(2);
  });

  it("names nothing when the design knows no such step, or the step gave no such role", async () => {
    const d = await plate();
    const pin = await d.box([60, 10], [70, 20], { distance: 30, name: "Pin" });
    await d.run("solid.move", { bodies: ["Plate"], translate: [0, 0, 5] });
    expect(await d.find({ step: "missing", role: `${d.step}:top` })).toEqual([]);
    const s = sceneOfSnapshot(await d.snap());
    for (const role of ["top#7", `${pin}:top`, "nothing"]) expect(resolveRef({ step: d.step, role }, s), role).toEqual([]);
    // Nor where a later join gave the body a face of that name: the chat's view needs the design's steps to tell.
    await d.run("solid.combine", { target: "Plate", tools: ["Pin"], operation: "join", keep_tools: false });
    const joined = sceneOfSnapshot(await d.snap()), never = { step: d.step, role: `${pin}:top` };
    expect(resolveRef(never, joined)).toEqual([]);
    expect(resolveInScene(never, scenePayload(joined), joined.snapshot!.state.steps)).toEqual([]);
    expect(await d.find({ step: pin, role: "top" })).toHaveLength(1);
  });
});

describe("fullName", () => {
  const name = (role: string) => fullName(role, "a", (id) => ["a", "b", "f"].includes(id));

  it("puts the maker in front of each part that names no step", () => {
    expect(name("top")).toBe("a:top");
    expect(name("a:top")).toBe("a:top");
    expect(name("b:top#2")).toBe("b:top#2");
    expect(name("side:l1|top")).toBe("a:side:l1|a:top");
    // A round's name holds the edge it replaced, whose bar parts no names.
    expect(name("f:blend(side:l1|top#2)|top")).toBe("a:top|f:blend(side:l1|top#2)");
  });

  it("names an edge of one face alike, wherever a boolean or a stitch put the step", () => {
    for (const role of ["open:top", "a:open:top", "open:a:top"]) expect(name(role), role).toBe("open:a:top");
    expect(name("b:seam:side:c1")).toBe("seam:b:side:c1");
  });

  it("is none for a place in a list", () => {
    for (const role of ["face:3", "edge:1", "b:face:2|top"]) expect(name(role), role).toBeNull();
  });
});

describe("namesBefore", () => {
  const face = (index: number, role: string) => ({ index, role, center: [index, 0, 0] as const, normal: [0, 0, 1] as const });
  const body = (faces: readonly string[], edges: readonly { role: string; of?: string }[], vertices: readonly { role: string; of?: string }[] = []) => ({
    faces: faces.map((r, i) => face(i, r)),
    edges: edges.map((e, index) => ({ index, ...e, midpoint: [index, 1, 0] as const })),
    vertices: vertices.map((v, index) => ({ index, ...v, point: [index, 2, 0] as const })),
  });
  const read = (now: ReturnType<typeof body>, before: ReturnType<typeof body>) => namesBefore(now, "a", [{ maker: "a", topology: before }], (id) => id === "a");

  it("does not take an edge for another that had its name by its number", () => {
    // `l1|top#2`: first the second edge between l1 and top, then the edge between l1 and the face top#2.
    const before = body(["l1", "top", "top#2"], [{ role: "l1|top" }, { role: "l1|top#2", of: "l1|top" }]);
    expect(read(body(["l1", "top", "top#2"], [{ role: "l1|top" }, { role: "l1|top#2" }]), before)).toEqual({ "a:l1|a:top#2": null });
  });

  it("keeps a corner apart from the face or the edge that has its role", () => {
    // An open sheet cut in two: each piece ends in corners of one face.
    const before = body(["top"], [{ role: "open:top" }], [{ role: "top" }]);
    const now = { ...body(["top", "top#2"], [{ role: "open:top" }, { role: "open:top#2" }], [{ role: "top" }, { role: "top#2" }]), faces: [face(0, "top"), { ...face(1, "top#2"), of: "top" }] };
    expect(read(now, before)).toEqual({ "a:top#2": "a:top", "open:a:top#2": "open:a:top", "corner a:top#2": "corner a:top" });
  });
});
