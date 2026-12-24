// A reference an agent or the user holds, looked up in the design after its body changed (src/view/names.ts): a face is
// named by the last step that changed its body, so the view follows it by its name in full through a chamfer, a fillet, a
// cut, a join, an undo and a rename. What it finds is checked by place: the same plane at the same height, and never a
// neighbour, a copy's face or another body's.

import { describe, expect, it } from "vitest";
import { followPicks, holdPick, pickPart, picksOf, resolveInScene, type Picked } from "../src/mcp/app/scene.js";
import { toolContext } from "../src/mcp/context.js";
import type { Snapshot } from "../src/runtime/protocol.js";
import { CadRuntime } from "../src/runtime/runtime.js";
import { lightRefs } from "../src/view/answers.js";
import { fullName, namesBefore } from "../src/view/names.js";
import { resolveRef, type Found } from "../src/view/refs.js";
import { sceneOfSnapshot } from "../src/view/scene.js";
import { scenePayload } from "../src/view/scenePayload.js";
import { driven, kernel, solver } from "./support.js";

type Ref = { step: string; role?: string; index?: number };

/** A plate 40 × 30 × 12 and what the tests do to it. */
async function plate() {
  const runtime = new CadRuntime(kernel, solver);
  runtime.handle({ kind: "new" });
  const ctx = toolContext(runtime);
  const { run, mutate } = driven(ctx);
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
  return { runtime, step, run, mutate, box, snap, find, face };
}

/** What the user picked and what the agent lit at `at` in the scene `then` (an edge by its midpoint, a corner by its place,
 *  a face by its centre), found again in the scene `now` as the chat's view follows a pick and as the app follows a
 *  highlight: where each lies, and on which body. */
function followed(kind: "face" | "edge" | "vertex", body: string, at: readonly number[], then: Snapshot, now: Snapshot) {
  const placesOf = (s: Snapshot, name: string): readonly (readonly number[])[] => {
    const b = s.bodies.find((x) => x.name === name)!, mesh = s.meshes[b.meshId]!;
    return kind === "face" ? mesh.faces.map((f) => f.center) : kind === "edge" ? mesh.edges.map((e) => e.midpoint) : b.vertices!.map((v) => v.point);
  };
  const near = placesOf(then, body).map((p) => Math.hypot(...p.map((x, i) => x - at[i]!)));
  const index = near.indexOf(Math.min(...near));
  expect(near[index]).toBeLessThan(1e-4);
  const a = sceneOfSnapshot(then), b = sceneOfSnapshot(now), before = scenePayload(a), scene = before.bodies.find((x) => x.name === body)!;
  const ref = (kind === "face" ? scene.faces : kind === "edge" ? scene.edges : scene.vertices)[index]!.ref!;
  const places = (found: readonly (Found | Picked)[]) =>
    found.map((f) => (f.kind === kind ? [f.body, ...placesOf(now, f.body)[f.index]!.map((x) => Math.round(x * 100) / 100)] : [f.kind])).sort((x, y) => Number(x[1]) - Number(y[1]) || Number(x[2]) - Number(y[2]));
  const picked = places(picksOf(followPicks([holdPick({ kind, body, index, label: "", ref }, before)], scenePayload(b))));
  const given = { [kind]: { step: ref.step, role: ref.role } };
  expect(places(resolveRef(given, b, then.built))).toEqual(picked);
  expect(places(lightRefs([given], a).kept.flatMap((r) => resolveRef(r, b, then.built)))).toEqual(picked);
  return picked;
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

  // A round over a pocket cuts its floor in two, and the fillet names the pieces by the walls they end at, not by a number.
  it("is found in both pieces of a pocket's floor that a round runs over, and from a piece when the round is undone", async () => {
    const d = await plate();
    const block = await d.box([0, 40], [40, 70], { distance: 20, operation: "new", name: "Block" });
    await d.run("sketch.create", { plane: { origin: [0, 40, 18], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } });
    await d.run("sketch.line", { points: [[10, 2], [30, 2], [30, 11], [26, 11], [26, 4], [14, 4], [14, 7], [10, 7]], closed: true });
    await d.run("sketch.finish", {});
    const pocket = await d.run("solid.extrude", { distance: 2, operation: "cut", targets: ["Block"] });
    const whole = await d.snap(), floor = whole.meshes[whole.bodies.find((b) => b.name === "Block")!.meshId]!.faces.find((f) => Math.abs(f.center[2] - 18) < 1e-6)!.center;
    const xs = (found: unknown[][]) => found.map(([body, x, , z]) => [body, Math.round(x as number), z]);
    await d.run("solid.fillet", { edges: [{ step: block, role: "side:l1|top" }], radius: 12 });
    const cut = await d.snap(), mesh = cut.meshes[cut.bodies.find((b) => b.name === "Block")!.meshId]!;
    const pieces = mesh.faces.filter((f) => Math.abs(f.center[2] - 18) < 1e-6).map((f) => f.center).sort((a, b) => a[0] - b[0]);
    expect(pieces).toHaveLength(2);
    expect(xs(followed("face", "Block", floor, whole, cut))).toEqual([["Block", 12, 18], ["Block", 28, 18]]);
    // By the name the pocket gave it, as an agent holds it.
    const mids = async (ref: Ref) => (await d.find(ref)).map((f) => (f.kind === "face" ? Math.round(mesh.faces[f.index]!.center[0]) : f.kind)).sort();
    expect(await mids({ step: pocket, role: `${block}:${pocket}:bottom` })).toEqual([12, 28]);
    // Each piece is itself after a later step, and the whole floor once the round is gone.
    await d.box([34, 60], [38, 64], { distance: 25, operation: "join", targets: ["Block"] });
    const later = await d.snap();
    pieces.forEach((at, i) => expect(xs(followed("face", "Block", at, cut, later))).toEqual([["Block", [12, 28][i], 18]]));
    for (const at of pieces) expect(xs(followed("face", "Block", at, cut, whole))).toEqual([["Block", Math.round(floor[0]), 18]]);
  });

  it("is found on the outer side of a shell's walls and on the rim, and an inner side nowhere before the shell", async () => {
    const d = await plate();
    const before = await d.snap(), bottom = [20, 15, 0], side = [20, 0, 6];
    const shell = await d.run("solid.shell", { faces: [{ step: d.step, role: "bottom" }], thickness: 2, direction: "outside" });
    const after = await d.snap();
    // The walls grow out of the plate: its side is now where their inner side is, and goes with the outer one all the same.
    expect(followed("face", "Plate", side, before, after)).toEqual([["Plate", 20, -2, 7]]);
    expect(followed("face", "Plate", [20, -2, 7], after, before)).toEqual([["Plate", ...side]]);
    expect(followed("face", "Plate", side, after, before)).toEqual([]);
    expect(await d.face({ step: shell, role: `${shell}:inner(side:l1)` })).toEqual(["Plate", ...side]);
    expect(followed("face", "Plate", bottom, before, after)).toEqual([["Plate", ...bottom]]);
    // Through a later step too, on both sides of the wall.
    await d.box([10, -5], [30, 3], { distance: 3, operation: "cut", targets: ["Plate"] });
    const cut = await d.snap();
    expect(followed("vertex", "Plate", [0, 0, 12], after, cut)).toEqual([["Plate", 0, 0, 12]]);
    expect(followed("vertex", "Plate", [0, 0, 12], cut, before)).toEqual([]);
    expect(followed("vertex", "Plate", [-2, -2, 14], cut, before)).toEqual([["Plate", 0, 0, 12]]);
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

  it("stays on its body when it was given by its number and the step's bodies are put in another order", async () => {
    const d = await plate();
    await d.box([60, 10], [70, 20], { distance: 30, name: "Pin" });
    const move = await d.run("solid.move", { bodies: ["Plate", "Pin"], translate: [0, 0, 5] });
    const s = await d.snap(), b = s.bodies.find((x) => x.name === "Plate")!;
    const index = 5, ref = { step: move, index: b.faces[index]!.ref!.index! };
    for (const given of [ref, { face: ref }]) {
      const lit = await light(d, [given]);
      expect(await lit()).toEqual([{ kind: "face", body: "Plate", index }]);
      await d.mutate({ op: "amend", stepId: move, params: { bodies: ["Pin", "Plate"] } });
      expect(await lit()).toEqual([{ kind: "face", body: "Plate", index }]);
      await d.mutate({ op: "undo" });
    }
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
    const scene = scenePayload(v);
    let held = resolveInScene(ref, scene).flatMap((f) => (f.kind === "face" ? [holdPick({ kind: f.kind, body: f.body, index: f.index, label: "", ref }, scene)] : []));
    return async () => {
      const t = await d.snap(), now = sceneOfSnapshot(t);
      held = followPicks(held, scenePayload(now));
      const lit = kept.flatMap((r) => resolveRef(r, now, s.built)).flatMap((f) => (f.kind === "face" ? [f] : []));
      return [lit, picksOf(held).flatMap((p) => (p.kind === "face" ? [p] : []))].map((list) => list.map((f) => Math.round(t.meshes[t.bodies.find((b) => b.name === f.body)!.meshId]!.faces[f.index]!.center[0] * 10) / 10));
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

  // A copy is built from no body, but its pieces have the numbers that the original's had.
  it("on a copy does not become another piece when an earlier cut of the original is deleted", async () => {
    for (const [command, params, y] of [["solid.mirror", { plane: "XZ" }, -15], ["solid.move", { translate: [0, 100, 0], copy: true }, 115]] as const) {
      const d = await plate();
      const first = await slot(d, 10, 15);
      await slot(d, 30, 35);
      await d.run(command, { bodies: ["Plate"], ...params });
      const then = await d.snap(), copy = then.bodies.find((b) => b.name !== "Plate")!.name;
      expect(followed("face", copy, [22.5, y, 12], then, then)).toEqual([[copy, 22.5, y, 12]]);
      await d.mutate({ op: "retract", stepId: first });
      expect(followed("face", copy, [22.5, y, 12], then, await d.snap()), command).toEqual([]);
      await d.mutate({ op: "undo" });
      expect(followed("face", copy, [22.5, y, 12], then, await d.snap()), command).toEqual([[copy, 22.5, y, 12]]);
    }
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

  // Held as the pieces it was in, the highlight would go with them: nothing says which of the two the one left is.
  it("is lit as long as anything of it is left, when it was lit in pieces by the ref of the whole", async () => {
    const d = await plate();
    const top = { step: d.step, role: "top" };
    await d.run("sketch.create", { plane: { origin: [0, 0, 6], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } });
    const sketch = await d.run("sketch.rectangle.two_point", { p0: [15, -5], p1: [20, 45] });
    await d.run("sketch.finish", {});
    const cut = await d.run("solid.extrude", { distance: 20, operation: "cut" });
    const then = await d.snap(), { kept, lit } = lightRefs([{ face: top }], sceneOfSnapshot(then));
    expect(lit).toBe(2);
    const xs = async () => {
      const s = await d.snap(), mesh = s.meshes[s.bodies[0]!.meshId]!;
      return kept.flatMap((r) => resolveRef(r, sceneOfSnapshot(s), then.built)).map((f) => (f.kind === "face" ? mesh.faces[f.index]!.center[0] : NaN)).sort((a, b) => a - b);
    };
    expect(await xs()).toEqual([7.5, 30]);
    await d.mutate({ op: "amend", stepId: sketch, params: { p1: [45, 45] } });
    expect(await xs()).toEqual([7.5]);
    await d.mutate({ op: "retract", stepId: cut });
    expect(await xs()).toEqual([20]);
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
    expect(held.map((p) => ys(picksOf(followPicks([holdPick(p, before)], after))))).toEqual([[5], [22.5]]);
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
    expect(at(picksOf(followPicks([holdPick(pick, before)], scenePayload(now))))).toEqual([[20, 45, 12]]);
  });
});

describe("beside faces that a join makes one", () => {
  /** A cut 6 mm deep from the top, over the rectangle from `p0` to `p1`. */
  const pocket = async (d: Awaited<ReturnType<typeof plate>>, p0: number[], p1: number[]) => {
    await d.run("sketch.create", { plane: { origin: [0, 0, 6], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } });
    await d.run("sketch.rectangle.two_point", { p0, p1 });
    await d.run("sketch.finish", {});
    await d.run("solid.extrude", { distance: 20, operation: "cut" });
  };

  // The join's own box lies flush with the plate's top and front, whose edge ends at a pocket: the box brings another
  // edge between the same two faces, which is not the one that was picked.
  it("an edge and a corner stay themselves, not the ones the join brought", async () => {
    const d = await plate();
    await pocket(d, [35, -5], [45, 5]);
    const then = await d.snap();
    await d.box([40, 0], [60, 30], { distance: 12, operation: "join" });
    const now = await d.snap();
    expect(now.meshes[now.bodies[0]!.meshId]!.edges.some(({ midpoint: m }) => Math.abs(m[0] - 50) < 1e-6 && Math.abs(m[1]) < 1e-6 && Math.abs(m[2] - 12) < 1e-6)).toBe(true);
    expect(followed("edge", "Plate", [17.5, 0, 12], then, now)).toEqual([["Plate", 17.5, 0, 12]]);
    expect(followed("vertex", "Plate", [35, 0, 12], then, now)).toEqual([["Plate", 35, 0, 12]]);
  });

  it("an edge that a chamfer took away does not come back where the two faces meet anew", async () => {
    const d = await plate();
    const then = await d.snap();
    await d.run("solid.chamfer", { edges: [{ step: d.step, role: "side:l1|top" }], distance: 1 });
    expect(followed("edge", "Plate", [20, 0, 12], then, await d.snap())).toEqual([]);
    await d.box([40, 0], [60, 30], { distance: 12, operation: "join" });
    const now = await d.snap();
    expect(now.meshes[now.bodies[0]!.meshId]!.edges.some(({ midpoint: m }) => Math.abs(m[0] - 50) < 1e-6 && Math.abs(m[1]) < 1e-6 && Math.abs(m[2] - 12) < 1e-6)).toBe(true);
    expect(followed("edge", "Plate", [20, 0, 12], then, now)).toEqual([]);
  });

  it("a piece of the plate is not looked for on the other body its step cut, when an earlier cut is deleted", async () => {
    const d = await plate();
    await d.box([50, 0], [60, 30], { distance: 12, name: "Block" });
    await pocket(d, [10, -5], [15, 35]);
    const slot = (await d.snap()).bodies.find((b) => b.name === "Plate")!.step;
    await pocket(d, [-5, 18], [65, 20]);
    const then = await d.snap(), front = [27.5, 9, 12];
    expect(new Set(then.bodies.map((b) => b.step)).size).toBe(1);
    await d.run("solid.combine", { target: "Plate", tools: ["Block"], operation: "join" });
    await d.mutate({ op: "retract", stepId: slot });
    for (const [, , y] of followed("face", "Plate", front, then, await d.snap())) expect(y).toBe(9);
  });

  // The joined body is as it was, and never had a face of the plate's.
  it("a piece of the plate does not become another by way of the body that was joined on, when an earlier cut is deleted", async () => {
    const d = await plate();
    const slot = await (async () => {
      await pocket(d, [10, -5], [15, 35]);
      return (await d.snap()).bodies[0]!.step;
    })();
    await pocket(d, [-5, 18], [45, 20]);
    await d.box([0, 30], [40, 44], { distance: 12, name: "Wing" });
    await d.run("solid.combine", { target: "Plate", tools: ["Wing"], operation: "join" });
    const then = await d.snap(), front = [27.5, 9, 12];
    expect(followed("face", "Plate", front, then, then)).toEqual([["Plate", ...front]]);
    await d.mutate({ op: "retract", stepId: slot });
    // The front of the top is one piece now, 40 long; the back, with the wing's, the other.
    for (const [, , y] of followed("face", "Plate", front, then, await d.snap())) expect(y).toBe(9);
  });

  it("an edge stays itself when the body is joined with its own mirror image", async () => {
    const d = await plate();
    await pocket(d, [-5, -5], [5, 5]);
    const then = await d.snap();
    await d.run("solid.mirror", { bodies: ["Plate"], plane: "XZ", combine: true });
    const now = await d.snap();
    expect(now.bodies).toHaveLength(1);
    expect(followed("edge", "Plate", [0, 17.5, 12], then, now)).toEqual([["Plate", 0, 17.5, 12]]);
  });

  it("an edge that a flush box makes longer is the longer one", async () => {
    const d = await plate();
    const then = await d.snap();
    await d.box([40, 0], [60, 30], { distance: 12, operation: "join" });
    expect(followed("edge", "Plate", [20, 0, 12], then, await d.snap())).toEqual([["Plate", 30, 0, 12]]);
  });

  // The kernel keeps the target's name for the face that two flush tops become.
  it("a face of the body that was used up is the face it became part of, and itself again after an undo", async () => {
    const d = await plate();
    await d.box([40, 0], [60, 30], { distance: 12, name: "Wing" });
    const apart = await d.snap();
    await d.run("solid.combine", { target: "Plate", tools: ["Wing"], operation: "join" });
    const joined = await d.snap();
    for (const [body, x] of [["Plate", 20], ["Wing", 50]] as const) {
      expect(followed("face", body, [x, 15, 12], apart, joined), body).toEqual([["Plate", 30, 15, 12]]);
      expect(followed("edge", body, [x, 0, 12], apart, joined), body).toEqual([["Plate", 30, 0, 12]]);
    }
    await d.mutate({ op: "undo" });
    const again = await d.snap();
    expect(followed("face", "Wing", [50, 15, 12], apart, again)).toEqual([["Wing", 50, 15, 12]]);
    // The joined face was both.
    expect(followed("face", "Plate", [30, 15, 12], joined, again)).toEqual([["Plate", 20, 15, 12], ["Wing", 50, 15, 12]]);
  });

  /** The centres of the faces a pick of the face at `at` is on, whenever asked, as the view follows it: at every change. */
  const pickAt = async (d: Awaited<ReturnType<typeof plate>>, body: string, at: readonly number[]) => {
    const s = await d.snap(), scene = scenePayload(sceneOfSnapshot(s)), b = scene.bodies.find((x) => x.name === body)!;
    const index = s.meshes[b.meshId]!.faces.findIndex((f) => Math.hypot(...f.center.map((x, i) => x - at[i]!)) < 1e-4);
    let held = [holdPick(pickPart(b, "face", index), scene)];
    return async () => {
      const now = await d.snap();
      held = followPicks(held, scenePayload(sceneOfSnapshot(now)));
      return picksOf(held).map((p) => (p.kind === "face" ? [p.body, ...now.meshes[now.bodies.find((x) => x.name === p.body)!.meshId]!.faces[p.index]!.center.map((x) => Math.round(x * 100) / 100)] : [p.kind]));
    };
  };

  it("a pick is the face that was clicked again once a join is undone, though the view showed the joined one", async () => {
    const d = await plate();
    await d.box([40, 0], [60, 30], { distance: 12, name: "Wing" });
    const picked = await pickAt(d, "Wing", [50, 15, 12]);
    await d.run("solid.combine", { target: "Plate", tools: ["Wing"], operation: "join" });
    expect(await picked()).toEqual([["Plate", 30, 15, 12]]);
    await d.mutate({ op: "undo" });
    expect(await picked()).toEqual([["Wing", 50, 15, 12]]);
  });

  it("a pick is the piece that was clicked again once a cut is undone and redone, though the view showed the whole", async () => {
    const d = await plate();
    await d.box([10, -5], [15, 35], { distance: 20, operation: "cut" });
    const picked = await pickAt(d, "Plate", [27.5, 15, 12]);
    await d.mutate({ op: "undo" });
    expect(await picked()).toEqual([["Plate", 20, 15, 12]]);
    await d.mutate({ op: "redo" });
    expect(await picked()).toEqual([["Plate", 27.5, 15, 12]]);
  });

  // Of tools with flush tops, the kernel makes one body before it intersects: its top is of all of them.
  it("a face of one of several tools is none on what an intersect leaves, which may hold no part of it", async () => {
    const d = await plate();
    await d.box([40, 0], [70, 30], { distance: 12, name: "Wing" });
    await d.box([10, 5], [30, 25], { distance: 12, name: "Core" });
    const then = await d.snap();
    await d.run("solid.combine", { target: "Core", tools: ["Plate", "Wing"], operation: "intersect" });
    const now = await d.snap();
    expect(followed("face", "Core", [20, 15, 12], then, now)).toEqual([["Core", 20, 15, 12]]);
    expect(followed("face", "Wing", [55, 15, 12], then, now)).toEqual([]);
  });

  // The kernel names that top after the first tool, here the plate, which the post does not touch.
  it("nor is the face it leaves that of the tool it is named after", async () => {
    const d = await plate();
    await d.box([40, 0], [70, 30], { distance: 12, name: "Wing" });
    await d.box([50, 5], [60, 25], { distance: 18, name: "Post" });
    const then = await d.snap();
    const picked = await pickAt(d, "Plate", [20, 15, 12]);
    await d.run("solid.combine", { target: "Post", tools: ["Plate", "Wing"], operation: "intersect" });
    const now = await d.snap();
    expect(now.bodies.map((b) => b.name)).toEqual(["Post"]);
    for (const [body, at] of [["Plate", [20, 15, 12]], ["Wing", [55, 15, 12]]] as const) expect(followed("face", body, at, then, now)).toEqual([]);
    expect(await picked()).toEqual([]);
    // What the post itself had is found: its wall, which the intersect cut lower.
    expect(followed("face", "Post", [55, 5, 9], then, now)).toEqual([["Post", 55, 5, 6]]);
    // The face the step left is one a pick keeps: a cut beside it leaves it as it was.
    const top = await pickAt(d, "Post", [55, 15, 12]);
    await d.box([50, 5], [60, 10], { distance: 3, operation: "cut" });
    expect(await top()).toEqual([["Post", 55, 15, 12]]);
    while ((await d.snap()).bodies.length < 3) await d.mutate({ op: "undo" });
    expect(await top()).toEqual([]);
  });

  /** The plate with a wing of the same height joined on, and what a step cuts from both. */
  const winged = async () => {
    const d = await plate();
    await d.box([40, 0], [60, 30], { distance: 12, name: "Wing" });
    const join = await d.run("solid.combine", { target: "Plate", tools: ["Wing"], operation: "join" });
    return { ...d, join };
  };

  // The joined top was the plate's and the wing's; no name says which of them a piece of it was cut from.
  it("a piece of what the join made one does not go on to the other body when the join is deleted", async () => {
    const d = await winged();
    const cut = await d.box([10, -5], [15, 35], { distance: 20, operation: "cut" });
    const then = await d.snap();
    for (const at of [[5, 15, 12], [37.5, 15, 12]]) expect(followed("face", "Plate", at, then, then)).toEqual([["Plate", ...at]]);
    expect(followed("edge", "Plate", [5, 0, 12], then, then)).toEqual([["Plate", 5, 0, 12]]);
    await d.mutate({ op: "retract", stepId: cut });
    expect(followed("face", "Plate", [5, 15, 12], then, await d.snap())).toEqual([["Plate", 30, 15, 12]]);
    await d.mutate({ op: "retract", stepId: d.join });
    // Both are whole again, and still nothing says which it was.
    expect(followed("face", "Plate", [5, 15, 12], then, await d.snap())).toEqual([]);
    await d.mutate({ op: "undo" });
    await d.mutate({ op: "undo" });
    await d.mutate({ op: "retract", stepId: d.join });
    const apart = await d.snap();
    expect(apart.bodies.map((b) => b.name).sort()).toEqual(["Plate", "Wing"]);
    for (const at of [[5, 15, 12], [37.5, 15, 12]]) expect(followed("face", "Plate", at, then, apart)).toEqual([]);
    expect(followed("edge", "Plate", [5, 0, 12], then, apart)).toEqual([]);
  });

  it("what a later step left of it does not either, though it kept its name", async () => {
    // The bar covers the plate's part of the back wall; what is left of it was the wing's.
    const d = await winged();
    const bar = await d.box([0, 30], [40, 44], { distance: 12, operation: "join" });
    const then = await d.snap(), wall = [50, 30, 6];
    expect(followed("face", "Plate", wall, then, then)).toEqual([["Plate", ...wall]]);
    expect(followed("edge", "Plate", [50, 30, 12], then, then)).toEqual([["Plate", 50, 30, 12]]);
    await d.mutate({ op: "retract", stepId: bar });
    expect(followed("face", "Plate", wall, then, await d.snap())).toEqual([["Plate", 30, 30, 6]]);
    await d.mutate({ op: "retract", stepId: d.join });
    const apart = await d.snap();
    expect(followed("face", "Plate", wall, then, apart)).toEqual([]);
    expect(followed("edge", "Plate", [50, 30, 12], then, apart)).toEqual([]);
  });

  it("nor what an intersect left of it, with a body that has a face and an edge in the same place", async () => {
    const d = await winged();
    await d.box([45, 0], [80, 30], { distance: 12, name: "Slab" });
    await d.run("solid.combine", { target: "Plate", tools: ["Slab"], operation: "intersect", keep_tools: true });
    const then = await d.snap(), top = [52.5, 15, 12], edge = [52.5, 0, 12];
    const picked = await pickAt(d, "Plate", top);
    expect(followed("edge", "Plate", edge, then, then)).toEqual([["Plate", ...edge]]);
    await d.mutate({ op: "undo" });
    expect(await picked()).toEqual([["Plate", 30, 15, 12]]);
    await d.mutate({ op: "redo" });
    // Without the join, the top of the plate alone is no part of what was picked: that was the wing's.
    await d.mutate({ op: "retract", stepId: d.join });
    const apart = await d.snap();
    expect(followed("face", "Plate", top, then, apart)).toEqual([]);
    expect(followed("edge", "Plate", edge, then, apart)).toEqual([]);
  });

  it("a piece of what a step added to it does not become the rest when that step is deleted", async () => {
    const d = await plate();
    const bar = await d.box([40, 0], [80, 30], { distance: 12, operation: "join" });
    await d.box([50, -5], [55, 35], { distance: 20, operation: "cut" });
    const then = await d.snap(), end = [67.5, 15, 12];
    expect(followed("face", "Plate", end, then, then)).toEqual([["Plate", ...end]]);
    await d.mutate({ op: "retract", stepId: bar });
    expect(followed("face", "Plate", end, then, await d.snap())).toEqual([]);
  });
});

describe("a wall that a cut left of a tool it kept", () => {
  it("is not the tool's own wall, which has its name, when the cut is taken back and both are joined", async () => {
    const d = await plate();
    await d.box([20, 20], [60, 50], { distance: 12, name: "Block" });
    await d.run("solid.combine", { target: "Block", tools: ["Plate"], operation: "cut", keep_tools: true });
    const then = await d.snap();
    expect(followed("face", "Block", [40, 25, 6], then, then)).toEqual([["Block", 40, 25, 6]]);
    await d.mutate({ op: "undo" });
    expect(followed("face", "Block", [40, 25, 6], then, await d.snap())).toEqual([]);
    await d.run("solid.combine", { target: "Plate", tools: ["Block"], operation: "join" });
    expect(followed("face", "Block", [40, 25, 6], then, await d.snap())).toEqual([]);
  });

  it("nor is its edge the one beside a wall of that name which an earlier join with the tool had left", async () => {
    const d = await plate();
    await d.box([15, 10], [25, 50], { distance: 12, name: "Post" });
    await d.run("solid.combine", { target: "Post", tools: ["Plate"], operation: "join", keep_tools: true });
    const cut = await d.run("solid.combine", { target: "Post", tools: ["Plate"], operation: "cut" });
    const then = await d.snap(), edge = [20, 30, 12];
    expect(followed("edge", "Post", edge, then, then)).toEqual([["Post", ...edge]]);
    // The join's wall lies on both sides of the post, with an edge each.
    await d.mutate({ op: "retract", stepId: cut });
    expect(followed("edge", "Post", edge, then, await d.snap())).toEqual([]);
  });

  it("nor is a wall that the tool only touched the tool's, once the cut is deleted", async () => {
    const d = await plate();
    await d.box([40, 0], [70, 30], { distance: 12, name: "Block" });
    // The bar takes a part of the wall away, where the plate touches the rest.
    await d.box([30, 20], [80, 40], { distance: 12, name: "Bar" });
    const cut = await d.run("solid.combine", { target: "Block", tools: ["Plate", "Bar"], operation: "cut" });
    const then = await d.snap(), wall = [40, 10, 6], edge = [40, 10, 12];
    expect(followed("face", "Block", wall, then, then)).toEqual([["Block", ...wall]]);
    await d.mutate({ op: "retract", stepId: cut });
    const now = await d.snap();
    expect(now.bodies.map((b) => b.name).sort()).toEqual(["Bar", "Block", "Plate"]);
    expect(followed("face", "Block", wall, then, now)).toEqual([["Block", 40, 15, 6]]);
    expect(followed("edge", "Block", edge, then, now)).toEqual([["Block", 40, 15, 12]]);
  });

  it("does not become what a join leaves of the tool's wall", async () => {
    const d = await plate();
    await d.box([20, 20], [60, 50], { distance: 12, name: "Block" });
    await d.run("solid.combine", { target: "Block", tools: ["Plate"], operation: "cut", keep_tools: true });
    const then = await d.snap();
    // The two walls touch from y = 20 to 30, and are inside the joined body; the plate's goes on from 0 to 20.
    await d.run("solid.combine", { target: "Plate", tools: ["Block"], operation: "join" });
    expect(followed("face", "Block", [40, 25, 6], then, await d.snap())).toEqual([]);
  });

  it("is not the wall that the same tool left when it was joined on before", async () => {
    const d = await plate();
    await d.box([10, 15], [20, 45], { distance: 12, name: "Block" });
    await d.run("solid.combine", { target: "Plate", tools: ["Block"], operation: "join", keep_tools: true });
    const then = await d.snap(), outer = [10, 37.5, 6];
    expect(followed("face", "Plate", outer, then, then)).toEqual([["Plate", ...outer]]);
    await d.run("solid.combine", { target: "Plate", tools: ["Block"], operation: "cut", keep_tools: true });
    const now = await d.snap();
    expect(now.meshes[now.bodies.find((b) => b.name === "Plate")!.meshId]!.faces.some(({ center: c }) => Math.hypot(c[0] - 10, c[1] - 22.5, c[2] - 6) < 1e-6)).toBe(true);
    expect(followed("face", "Plate", outer, then, now)).toEqual([]);
  });

  it("stays, with its edges and corners, when the tool is moved and cuts again, kept or not", async () => {
    for (const keep_tools of [true, false]) {
      const d = await plate();
      await d.box([5, 5], [10, 20], { distance: 12, name: "Block" });
      await d.run("solid.combine", { target: "Plate", tools: ["Block"], operation: "cut", keep_tools: true });
      const then = await d.snap();
      await d.run("solid.move", { bodies: ["Block"], translate: [20, 0, 0] });
      const moved = await d.snap();
      await d.run("solid.combine", { target: "Plate", tools: ["Block"], operation: "cut", keep_tools });
      const now = await d.snap();
      for (const [kind, at] of [["face", [5, 12.5, 6]], ["face", [10, 12.5, 6]], ["face", [7.5, 5, 6]], ["edge", [5, 12.5, 12]], ["edge", [10, 5, 6]], ["vertex", [5, 20, 12]]] as const) {
        expect(followed(kind, "Plate", at, then, now), `${kind} ${at}`).toEqual([["Plate", ...at]]);
        // The other way too: the pocket's, and never the tool's own of that name.
        const pocket = followed(kind, "Plate", at, now, moved);
        expect(pocket, `${kind} ${at}`).toEqual([["Plate", ...at]]);
      }
      // The tool's own wall is the second pocket's where it was used up, and never the first one's.
      expect(followed("face", "Block", [25, 12.5, 6], moved, now)).toEqual([[keep_tools ? "Block" : "Plate", 25, 12.5, 6]]);
    }
  });
});

describe("a face of a body and of its mirrored copy", () => {
  // A step that changed both may have named a face of either. The copy's names begin with the mirror step, so the plate's
  // are not looked for on it.
  it("is not found by way of the copy when the plate was cut another way and the copy joined to it", async () => {
    const d = await plate();
    await d.box([30, 5], [35, 10], { distance: 20, operation: "cut" });
    await d.run("solid.mirror", { bodies: ["Plate"], plane: "XZ", name: "Image" });
    await d.box([10, -35], [15, 35], { distance: 20, operation: "cut" });
    const then = await d.snap(), left = [5, 15, 12];
    expect(new Set(then.bodies.map((b) => b.step)).size).toBe(1);
    expect(followed("face", "Plate", left, then, then)).toEqual([["Plate", ...left]]);
    await d.mutate({ op: "undo" });
    await d.box([-5, 18], [45, 20], { distance: 20, operation: "cut" });
    expect(followed("face", "Plate", left, then, await d.snap())).toEqual([]);
    await d.run("solid.combine", { target: "Plate", tools: ["Image"], operation: "join" });
    expect(followed("face", "Plate", left, then, await d.snap())).toEqual([]);
  });
});

describe("a face of an imported file", () => {
  // The names of an import's faces are their numbers in the file, so the same name is another face once a linked file was
  // written anew in another order.
  /** A design with the plate as a linked STEP file, 100 mm beside the plate; `update` reads one of the file's two versions. */
  async function linked() {
    const source = await plate();
    const file = source.runtime.ops.file.exportStep({ name: "Part" });
    if (!file.ok) throw new Error(file.error.what);
    const turned = file.value.data.replace(/CLOSED_SHELL\('',\(([^)]*)\)\)/u, (_, list: string) => `CLOSED_SHELL('',(${list.split(",").reverse().join(",")}))`);
    expect(turned).not.toBe(file.value.data);
    const d = await plate();
    const versions = [file.value.data, turned].map((text) => {
      const added = d.runtime.ops.addAsset(new TextEncoder().encode(text));
      if (!added.ok) throw new Error(added.error.what);
      return added.value.asset;
    });
    await d.run("solid.move", { bodies: ["Plate"], translate: [100, 0, 0] });
    const link = { file: "/parts/part.step" };
    const step = await d.run("file.insert_step", { path: versions[0], name: "Part", link });
    const update = (version: 0 | 1) => d.run("component.apply_link_update", { updates: [{ step, path: versions[version], link }] });
    return { ...d, update, body: (await d.snap()).bodies.find((b) => b.name !== "Plate" || b.component !== undefined)!.name };
  }

  it("is not the face that has its number in the file's next version, and is found again when the update is undone", async () => {
    const d = await linked(), { body } = d;
    const then = await d.snap(), top = [20, 15, 12];
    expect(followed("face", body, top, then, then)).toEqual([[body, ...top]]);
    await d.update(1);
    expect(followed("face", body, top, then, await d.snap())).toEqual([]);
    await d.mutate({ op: "undo" });
    expect(followed("face", body, top, then, await d.snap())).toEqual([[body, ...top]]);
    // So it is of a later step's name for the face, which holds the import's.
    await d.box([10, 10], [20, 20], { distance: 20, operation: "cut" });
    const cut = await d.snap(), rest = cut.meshes[cut.bodies.find((b) => b.name === body)!.meshId]!.faces.find((f) => Math.abs(f.center[2] - 12) < 1e-6)!.center;
    expect(followed("face", body, rest, cut, cut)).toHaveLength(1);
    await d.update(1);
    expect(followed("face", body, rest, cut, await d.snap())).toEqual([]);
  });

  it("is not that one either on a copy of the import, or on what was made from its faces", async () => {
    for (const [command, params, y, up] of [["solid.move", { translate: [0, 100, 0], copy: true }, 100, 1], ["solid.mirror", { plane: "XZ" }, 0, -1]] as const) {
      const d = await linked();
      await d.run(command, { bodies: [d.body], name: "Copy", ...params });
      const copied = await d.snap(), copy = copied.bodies.find((b) => b.name === "Copy")!;
      const top = [20, y + up * 15, 12], front = [20, y, 6];
      const ref = (at: readonly number[]) => ({ step: copy.step, role: copy.faces[copied.meshes[copy.meshId]!.faces.findIndex((f) => Math.hypot(...f.center.map((x, i) => x - at[i]!)) < 1e-4)]!.ref!.role! });
      await d.run("surface.offset", { faces: [ref(top), ref(front)], distance: 3, name: "Skin" });
      await d.run("surface.offset", { faces: [ref(top)], distance: 30, name: "Lid" });
      await d.run("surface.thicken", { bodies: ["Lid"], thickness: 2, name: "Slab" });
      const then = await d.snap();
      const picks = [["Copy", top], ...["Skin", "Slab"].map((name) => [name, then.meshes[then.bodies.find((b) => b.name === name)!.meshId]!.faces[0]!.center] as const)] as const;
      for (const [body, at] of picks) expect(followed("face", body, at, then, then), `${command} ${body}`).toHaveLength(1);
      await d.update(1);
      const now = await d.snap();
      expect(now.bodies.map((b) => b.name).sort()).toEqual(then.bodies.map((b) => b.name).sort());
      for (const [body, at] of picks) expect(followed("face", body, at, then, now), `${command} ${body}`).toEqual([]);
    }
  });
});

describe("a corner whose role an edge has too", () => {
  // A hole's rim is one edge, which closes at a corner between the same two faces.
  it("is lit, and not the rim, when both are named by the step that made them", async () => {
    const d = await plate();
    await d.run("sketch.create", { plane: "XY" });
    await d.run("sketch.circle.center", { center: [20, 15], radius: 5 });
    await d.run("sketch.finish", {});
    await d.run("solid.extrude", { distance: 20, operation: "cut" });
    const snap = await d.snap(), s = sceneOfSnapshot(snap), body = snap.bodies[0]!;
    const index = body.vertices!.findIndex(({ point: p }) => Math.abs(Math.hypot(p[0] - 20, p[1] - 15) - 5) < 1e-6 && p[2] === 12);
    const { step, role } = body.vertices![index]!.ref!;
    expect(body.edges.some((e) => e.ref?.step === step && e.ref.role === role)).toBe(true);
    const corner = { vertex: { step, role } }, { kept, lit } = lightRefs([corner], s), found = [{ kind: "vertex", body: "Plate", index }];
    expect(lit).toBe(1);
    expect(kept.flatMap((r) => resolveRef(r, s, snap.built))).toEqual(found);
    expect(resolveInScene(corner, scenePayload(s))).toEqual(found);
    await d.run("solid.chamfer", { edges: [{ step: d.step, role: "side:l1|top" }], distance: 2 });
    expect(followed("vertex", "Plate", body.vertices![index]!.point, snap, await d.snap())).toEqual([["Plate", 25, 15, 12]]);
  });
});

describe("the open edges of a surface body", () => {
  /** The plate without its top: a box that is open above. */
  const openBox = async () => {
    const d = await plate();
    await d.run("surface.unstitch", { body: "Plate", faces: [{ step: d.step, role: "top" }], name: "Lid" });
    const wall = async (body: string, end: string) => {
      const { step, role } = (await d.snap()).bodies.find((b) => b.name === body)!.faces.find((f) => f.ref?.role?.endsWith(end))!.ref!;
      return { step, role };
    };
    return { ...d, wall };
  };

  it("stay the edges they are when another face is taken out beside them", async () => {
    const d = await openBox();
    const then = await d.snap();
    await d.run("surface.unstitch", { body: "Plate", faces: [await d.wall("Plate", "side:l1")], name: "Front" });
    const now = await d.snap();
    // The wall at x = 40 has a second open edge now, where the front wall was.
    expect(followed("edge", "Plate", [40, 15, 12], then, now)).toEqual([["Plate", 40, 15, 12]]);
    expect(followed("edge", "Plate", [0, 15, 12], then, now)).toEqual([["Plate", 0, 15, 12]]);
  });

  it("are found where they were when the face is made longer at another", async () => {
    const d = await openBox();
    const then = await d.snap(), lid = then.bodies.find((b) => b.name === "Lid")!, mesh = then.meshes[lid.meshId]!;
    const { step, role } = lid.edges[mesh.edges.findIndex((e) => Math.abs(e.midpoint[1]) < 1e-6)]!.ref!;
    await d.run("surface.extend", { edges: [{ step, role }], distance: 5 });
    const now = await d.snap();
    expect(followed("edge", "Lid", [20, 30, 12], then, now)).toEqual([["Lid", 20, 30, 12]]);
    expect(followed("edge", "Lid", [40, 15, 12], then, now)).toEqual([["Lid", 40, 12.5, 12]]);
  });

  it("are none where two of one body have the same name", async () => {
    const d = await openBox();
    const block = await d.box([40, 0], [60, 30], { distance: 12, name: "Block" });
    await d.run("surface.unstitch", { body: "Block", faces: [{ step: block, role: "side:l4" }], name: "Side" });
    await d.run("surface.stitch", { bodies: ["Plate", "Block"], allow_open: true, name: "Both" });
    const then = await d.snap();
    // The front wall was open above, and opens at x = 0 too: `<plate>:open:side:l1` and `open:<plate>:side:l1`.
    await d.run("surface.unstitch", { body: "Both", faces: [await d.wall("Both", `${d.step}:side:l4`)], name: "Left" });
    const now = await d.snap();
    expect(followed("edge", "Both", [20, 0, 12], then, now)).toEqual([]);
    expect(followed("face", "Both", [20, 0, 6], then, now)).toEqual([["Both", 20, 0, 6]]);
    // Lit now, each is itself, by the name its step gave it. A move leaves the two as they are.
    const s = sceneOfSnapshot(now), both = now.bodies.find((b) => b.name === "Both")!, mesh = now.meshes[both.meshId]!;
    for (const at of [[20, 0, 12], [0, 0, 6]]) {
      const index = mesh.edges.findIndex((e) => Math.hypot(...e.midpoint.map((x, i) => x - at[i]!)) < 1e-4), { step, role } = both.edges[index]!.ref!;
      expect(lightRefs([{ edge: { step, role } }], s).kept.flatMap((r) => resolveRef(r, s, now.built))).toEqual([{ kind: "edge", body: "Both", index }]);
    }
    await d.run("solid.move", { bodies: ["Both"], translate: [100, 0, 0] });
    expect(followed("edge", "Both", [20, 0, 12], now, await d.snap())).toEqual([]);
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
  const read = (now: ReturnType<typeof body>, before: ReturnType<typeof body>) => namesBefore(now, "a", [{ maker: "a", topology: before }], (id) => id === "a" || id === "b");

  it("does not take an edge for another that had its name by its number", () => {
    // `l1|top#2`: first the second edge between l1 and top, then the edge between l1 and the face top#2.
    const before = body(["l1", "top", "top#2"], [{ role: "l1|top" }, { role: "l1|top#2", of: "l1|top" }]);
    expect(read(body(["l1", "top", "top#2"], [{ role: "l1|top" }, { role: "l2|top" }, { role: "l1|top#2" }]), before)).toMatchObject({ "a:l1|a:top#2": null });
    // In the place it had, it is the one that had the name.
    expect(read(body(["l1", "top", "top#2"], [{ role: "l1|top" }, { role: "l1|top#2" }]), before)).toBeUndefined();
  });

  it("keeps a corner apart from the face or the edge that has its role", () => {
    // An open sheet cut in two: each piece ends in corners of one face.
    const before = body(["top"], [{ role: "open:top" }], [{ role: "top" }]);
    const now = { ...body(["top", "top#2"], [{ role: "open:top" }, { role: "open:top#2" }], [{ role: "top" }, { role: "top#2" }]), faces: [face(0, "top"), { ...face(1, "top#2"), of: "top" }] };
    expect(read(now, before)).toEqual({ "a:top#2": "a:top", "open:a:top#2": "open:a:top", "corner a:top#2": null });
  });
});
