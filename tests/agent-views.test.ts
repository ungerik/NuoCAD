// browser.find, browser.show_hidden_at, view.frame, view.normal_to, view.save, view.list, view.delete and
// view.status_details (docs/plans/2027-01-01-agent-command-interfaces.md): what a design holds and hides, and cameras that
// say what they are of, all without anyone's view.

import { describe, expect, it } from "vitest";
import { DesignOps, type OpResult } from "../src/ops/cadops.js";
import { axes } from "../src/view/orbit.js";
import { orbitCamera, turned } from "../src/view/cameras.js";
import { DEFAULT_CAMERA } from "../src/view/orbit.js";
import { expectClose, kernel, meta, must, refused, reopened, solver } from "./support.js";

type Reply = OpResult & Record<string, any>;
const run = (ops: DesignOps, command: string, params: Record<string, unknown>) => must(ops.execute(command, params, meta(ops, command))) as Reply;
const no = (ops: DesignOps, command: string, params: Record<string, unknown>, code = "BadParams") => refused(ops.execute(command, params, meta(ops, command)), code as never);
const read = (ops: DesignOps, command: string, params: Record<string, unknown> = {}) => must(ops.read(command, params)) as any;
const noRead = (ops: DesignOps, command: string, params: Record<string, unknown>, code = "BadParams") => refused(ops.read(command, params), code as never);
const asIs = (ops: DesignOps) => JSON.stringify([ops.entries(), ops.revision, ops.getState()]);
const fresh = () => new DesignOps(kernel, solver);
const vec = (got: readonly number[], want: readonly number[], tolerance = 1e-5) => got.forEach((v, i) => expectClose(v, want[i]!, tolerance));
/** Which way a camera looks, and what is up in its picture. */
const looks = (c: any) => {
  const a = axes(orbitCamera(c));
  return { back: a.back, up: a.up };
};
const faceTo = (ops: DesignOps, body: string, normal: readonly number[]) => read(ops, "model.faces", { body }).faces.find((f: any) => f.plane_normal?.every((v: number, i: number) => Math.abs(v - normal[i]!) < 1e-9)).face;

/** A bracket (an L would do: a 40 × 20 × 10 block with a 6 mm hole) placed twice, and a lid of the design over the first. */
function shop() {
  const ops = fresh();
  const comp = must(ops.component.create({ name: "Bracket" }, meta(ops, "a part"))).component!;
  must(ops.component.activate({ component: comp }, meta(ops, "into it") as never));
  const block = run(ops, "solid.box", { corner: [0, 0, 0], length: 40, width: 20, height: 10, name: "Block" }).feature;
  run(ops, "solid.hole", { position: [10, 10, 10], direction: [0, 0, -1], diameter: 6 });
  const plane = run(ops, "construct.plane.offset", { base: "XY", offset: 30, name: "Above" }).feature;
  must(ops.component.activate({ component: "root" }, meta(ops, "out again") as never));
  const first = [...ops.getState().occurrences!][0]!.id;
  const second = must(ops.occurrence.copy({ component: "Bracket", translate: [0, 100, 0] }, meta(ops, "another"))) as Reply;
  const other = ops.getState().occurrences!.find((o) => o.id !== first)!.id;
  void second;
  run(ops, "solid.box", { corner: [-5, -5, 20], length: 60, width: 40, height: 2, name: "Lid" });
  return { ops, comp, block, plane, first, other };
}

describe("browser.find", () => {
  it("gives every placement its own match, with a reference the next call takes", () => {
    const { ops, comp, plane, first, other } = shop();
    const before = asIs(ops);
    const all = read(ops, "browser.find", { text: "b" });
    expect(all.found.map((m: any) => [m.kind, m.name])).toEqual(expect.arrayContaining([["component", "Bracket:1"], ["component", "Bracket:2"], ["body", "Block"], ["body", "Block (Bracket:2)"], ["construction", "Above"], ["construction", "Above (Bracket:2)"]]));
    const block = all.found.filter((m: any) => m.kind === "body");
    expect(block).toMatchObject([{ what: "solid", component: comp, path: [first], ref: { body: "Block" } }, { path: [other], ref: { body: "Block (Bracket:2)" } }]);
    expect(block[0].id).toBe(block[1].id);
    // The reference of the second placement's plane is that plane: 100 mm along.
    const ref = all.found.find((m: any) => m.name === "Above (Bracket:2)").ref;
    expect(ref).toEqual({ plane, path: [other] });
    vec(read(ops, "view.normal_to", { target: ref }).at, [0, 100, 30]);
    for (const m of all.found) if (m.ref && !("occurrence" in m.ref)) expect(read(ops, "edit.try", { id: "view.save", params: { name: "x", camera: { target: [0, 0, 0], yaw: 0, pitch: 0, distance: 100 }, targets: [m.ref] } }).would).toBe("land");
    expect(asIs(ops)).toBe(before);
  });

  it("takes * and ?, ids, kinds, a component and a placement, and pages", () => {
    const { ops, comp, first, other } = shop();
    const names = (p: Record<string, unknown>) => read(ops, "browser.find", p).found.map((m: any) => m.name);
    expect(names({ text: "*:1" })).toEqual(["Bracket:1"]);
    expect(names({ text: "L?D", kinds: ["body"] })).toEqual(["Lid"]);
    expect(names({ text: "li", kinds: ["body"] })).toEqual(["Lid"]);
    expect(names({ text: "li*o", kinds: ["body"] })).toEqual([]);
    expect(names({ text: "*b*a*c*e*t*b*a*c*e*t*b*a*c*e*t*x" })).toEqual([]);
    expect(read(ops, "browser.find", { text: comp }).found.map((m: any) => m.kind)).toEqual(["component", "component"]);
    expect(names({ kinds: ["body"], component: "root" })).toEqual(["Lid"]);
    expect(names({ kinds: ["body"], within: [other] })).toEqual(["Block (Bracket:2)"]);
    expect(names({ kinds: ["body"], within: [first] })).toEqual(["Block"]);
    const one = read(ops, "browser.find", { kinds: ["body"], limit: 2 });
    expect(one).toMatchObject({ total: 3, incomplete: true });
    expect(read(ops, "browser.find", { kinds: ["body"], limit: 2, offset: 2 })).toMatchObject({ found: [{ name: "Block (Bracket:2)" }], total: 3, incomplete: false });
    expect(noRead(ops, "browser.find", {}).context["pointer"]).toBe("/text");
    expect(noRead(ops, "browser.find", { kinds: ["body"], component: "Bracke" }).context["candidates"]).toContain("Bracket");
    expect(noRead(ops, "browser.find", { kinds: ["body"], within: ["nowhere"] }, "UnresolvedReference").context["pointer"]).toBe("/within");
  });

  it("finds features with how they stand, groups and saved views", () => {
    const { ops, block } = shop();
    const box = read(ops, "browser.find", { text: block, kinds: ["feature"] }).found[0];
    expect(box).toMatchObject({ what: "solid.box", id: block, status: "ok", ref: null });
    run(ops, "timeline.move_to_group", { features: [block], name: "Body work" });
    run(ops, "view.save", { name: "Work shot", camera: { target: [0, 0, 0], yaw: 0, pitch: 0, distance: 100 } });
    run(ops, "timeline.suppress", { features: [block] });
    expect(read(ops, "browser.find", { text: "work" }).found.map((m: any) => [m.kind, m.name])).toEqual([["group", "Body work"], ["view", "Work shot"]]);
    expect(read(ops, "browser.find", { text: block, kinds: ["feature"] }).found[0].status).toBe("suppressed");
  });
});

describe("browser.show_hidden_at", () => {
  it("lists what a ray passes in order, through the hole and beside it, and shows nothing", () => {
    const { ops } = shop();
    const before = asIs(ops);
    const beside = read(ops, "browser.show_hidden_at", { origin: [30, 10, 50], direction: [0, 0, -2] });
    expect(beside.direction).toEqual([0, 0, -1]);
    expect(beside.hits).toMatchObject([
      { body: "Lid", state: "first", in_front: [], enter: { distance_mm: 28 }, leave: { distance_mm: 30 }, thickness_mm: 2 },
      { body: "Block", state: "behind", in_front: ["Lid"], enter: { distance_mm: 40, point: [30, 10, 10] }, leave: { distance_mm: 50 }, thickness_mm: 10 },
    ]);
    expect(beside.hidden).toEqual(["Block"]);
    // The face it enters by is one a command takes.
    expect(read(ops, "view.normal_to", { target: { ...beside.hits[1].enter.face, body: "Block" } }).looks).toEqual([0, 0, -1]);
    expect(read(ops, "browser.show_hidden_at", { origin: [10, 10, 50], direction: [0, 0, -1] }).hits.map((h: any) => h.body)).toEqual(["Lid"]);
    // The second placement is a body of its own.
    expect(read(ops, "browser.show_hidden_at", { origin: [30, 200, 5], direction: [0, -1, 0] }).hits.map((h: any) => h.body)).toEqual(["Block (Bracket:2)", "Block"]);
    expect(asIs(ops)).toBe(before);
  });

  it("counts bodies named as hidden, starts inside one, stops where it is told and passes a hole's two walls", () => {
    const { ops } = shop();
    const without = read(ops, "browser.show_hidden_at", { origin: [30, 10, 50], direction: [0, 0, -1], hidden: ["Lid"] });
    expect(without.hits).toMatchObject([{ body: "Lid", state: "not_shown" }, { body: "Block", state: "first", in_front: [] }]);
    expect(without.hidden).toEqual(["Lid"]);
    const inside = read(ops, "browser.show_hidden_at", { origin: [30, 10, 5], direction: [0, 0, 1], bodies: ["Block"] });
    expect(inside.hits).toMatchObject([{ body: "Block", state: "first", enter: null, leave: { distance_mm: 5 }, thickness_mm: 5 }]);
    expect(read(ops, "browser.show_hidden_at", { origin: [30, 10, 50], direction: [0, 0, -1], within_mm: 35 }).hits.map((h: any) => h.body)).toEqual(["Lid"]);
    const across = read(ops, "browser.show_hidden_at", { origin: [-10, 10, 5], direction: [1, 0, 0], bodies: ["Block"] });
    expect(across.hits.map((h: any) => h.thickness_mm.toFixed(6))).toEqual(["7.000000", "27.000000"]);
    expect(across.hits.map((h: any) => h.state)).toEqual(["first", "first"]);
    expect(read(ops, "browser.show_hidden_at", { origin: [0, 0, 500], direction: [0, 0, 1] })).toMatchObject({ hits: [], total: 0, looked_at: 0 });
    expect(noRead(ops, "browser.show_hidden_at", { origin: [0, 0, 0], direction: [0, 0, 0] }).context["pointer"]).toBe("/direction");
    expect(noRead(ops, "browser.show_hidden_at", { origin: [0, 0, 0], direction: [0, 0, 1], hidden: ["Lids"] }, "UnresolvedReference").context["pointer"]).toBe("/hidden/0");
  });
});

describe("view.frame", () => {
  it("turns the standard views and leaves the geometry, undone and reopened with the design", () => {
    const ops = fresh();
    run(ops, "solid.box", { corner: [0, 0, 0], length: 40, width: 20, height: 10, name: "Part" });
    const bodies = JSON.stringify(ops.getState().bodies);
    const r = run(ops, "view.frame", { front: [1, 0, 0], top: [0, 0, 1] });
    expect(r).toMatchObject({ changed: true, set: true, was: { front: [0, -1, 0], top: [0, 0, 1] }, frame: { front: [1, 0, 0], top: [0, 0, 1] } });
    expect(JSON.stringify(ops.getState().bodies)).toBe(bodies);
    const frame = ops.getState().viewFrame!;
    const see = (name: "front" | "back" | "left" | "right" | "top" | "bottom" | "iso") => axes(turned(DEFAULT_CAMERA, name, 1.6, null, frame));
    vec(see("front").back, [1, 0, 0]);
    vec(see("front").up, [0, 0, 1]);
    vec(see("back").back, [-1, 0, 0]);
    vec(see("right").back, [0, 1, 0]);
    vec(see("left").back, [0, -1, 0]);
    vec(see("top").back, [0, 0, 1], 2e-4);
    vec(see("top").up, [-1, 0, 0], 2e-4);
    const s = 1 / Math.sqrt(3);
    vec(see("iso").back, [s, s, s], 1e-5);
    expect(run(ops, "view.frame", { front: [2, 0, 0], top: [0, 0, 3] })).toMatchObject({ changed: false });
    expect(reopened(ops).getState().viewFrame).toEqual(frame);
    must(ops.undo(meta(ops, "back")));
    expect(ops.getState().viewFrame).toBeUndefined();
    must(ops.redo(meta(ops, "again")));
    expect(run(ops, "view.frame", { reset: true })).toMatchObject({ changed: true, set: false, frame: { front: [0, -1, 0], top: [0, 0, 1] } });
    expect(ops.getState().viewFrame).toBeUndefined();
  });

  it("stands a part up by its own faces, tilted ones too, and refuses axes that are no frame", () => {
    const ops = fresh();
    run(ops, "solid.box", { corner: [0, 0, 0], length: 40, width: 20, height: 10, name: "Part" });
    run(ops, "solid.move", { bodies: ["Part"], axis: [1, 1, 0], angle: 30 });
    const faces = read(ops, "model.faces", { body: "Part" }).faces;
    const [a, b] = [faces[0], faces.find((f: any) => Math.abs(f.plane_normal.reduce((n: number, v: number, i: number) => n + v * faces[0].plane_normal[i], 0)) < 1e-6)];
    const r = run(ops, "view.frame", { front: a.face, top: b.face });
    vec((r.frame as any).front, a.plane_normal);
    vec((r.frame as any).top, b.plane_normal);
    const seen = axes(turned(DEFAULT_CAMERA, "front", 1.6, null, ops.getState().viewFrame));
    vec(seen.back, a.plane_normal);
    vec(seen.up, b.plane_normal);
    const before = asIs(ops);
    const e = no(ops, "view.frame", { front: [1, 0, 0], top: [0.1, 0, 1] });
    expect(e.context).toMatchObject({ pointer: "/top" });
    vec(e.context["nearest_top"] as number[], [0, 0, 1]);
    expect(no(ops, "view.frame", { front: [0, 0, 1], top: [0, 0, 1] }).what).toMatch(/0.0000° apart/);
    expect(no(ops, "view.frame", { front: [0, 0, 0], top: [0, 0, 1] }).context["pointer"]).toBe("/front");
    expect(no(ops, "view.frame", { front: [0, 0, 1] }).context["pointer"]).toBe("/top");
    expect(no(ops, "view.frame", { reset: true, top: [0, 0, 1] }).context["pointer"]).toBe("/reset");
    const edge = read(ops, "model.edges", { body: "Part" }).edges[0].edge;
    expect(no(ops, "view.frame", { front: edge, top: [0, 0, 1] }).context["either"]).toHaveLength(2);
    expect(no(ops, "view.frame", { front: { body: "Part" }, top: [0, 0, 1] }).context["pointer"]).toBe("/front");
    expect(asIs(ops)).toBe(before);
  });
});

describe("view.normal_to", () => {
  it("looks at a face from outside, from behind, with the top asked for, and keeps a scale", () => {
    const { ops } = shop();
    const front = faceTo(ops, "Block", [0, -1, 0]), right = faceTo(ops, "Block", [1, 0, 0]), top = faceTo(ops, "Block", [0, 0, 1]);
    const before = asIs(ops);
    const r = read(ops, "view.normal_to", { target: front });
    expect(r).toMatchObject({ side: "positive", sided: true, looks: [0, 1, 0], up: [0, 0, 1], up_from: "the design's TOP", at: [20, 0, 5], target: { kind: "face", shape: "plane" } });
    vec(looks(r.camera).back, [0, -1, 0]);
    vec(looks(r.other_side).back, [0, 1, 0]);
    // All of the 40 × 10 face, with the margin a fit leaves, and no more: 40 mm across a picture 1.6 times as wide as high.
    expectClose(r.camera.distance, 40 / 2 / 1.6 / 0.85 / 0.4, 1e-3);
    vec(r.eye, [20, -r.camera.distance, 5]);
    expect(read(ops, "view.normal_to", { target: front, side: "negative" })).toMatchObject({ looks: [0, -1, 0], side: "negative" });
    const turned = read(ops, "view.normal_to", { target: front, up: right });
    vec(turned.up, [1, 0, 0]);
    vec(looks(turned.camera).up, [1, 0, 0]);
    expect(turned.up_from).toMatch(/face/);
    // Straight down: TOP is along the view, so the design's back is up, as in the Top view.
    expect(read(ops, "view.normal_to", { target: top })).toMatchObject({ up: [0, 1, 0], up_from: expect.stringContaining("back") });
    const kept = read(ops, "view.normal_to", { target: front, camera: { target: [1, 2, 3], yaw: 10, pitch: 20, distance: 77, fov: 30 }, at: [5, 3, 5] });
    expect(kept.camera).toMatchObject({ target: [5, 3, 5], distance: 77, fov: 30 });
    expectClose(kept.off_target_mm, 3);
    expect(asIs(ops)).toBe(before);
  });

  it("asks which way along an edge, and which point of a curved face", () => {
    const { ops } = shop();
    const edges = read(ops, "model.edges", { body: "Block" }).edges;
    const line = edges.find((e: any) => e.curve === "line");
    const ask = noRead(ops, "view.normal_to", { target: line.edge });
    expect(ask.context["pointer"]).toBe("/side");
    const one = (ask.context["positive"] as any).from, along = read(ops, "view.normal_to", { target: line.edge, side: "positive" });
    vec(along.looks, one.map((v: number) => -v));
    vec(read(ops, "view.normal_to", { target: line.edge, side: "negative" }).looks, one);
    const rim = edges.find((e: any) => e.circle);
    const into = read(ops, "view.normal_to", { target: rim.edge, side: "positive" });
    vec(into.at, rim.circle.center);
    expectClose(Math.abs(into.looks[2]), 1);
    const wall = read(ops, "model.faces", { body: "Block" }).faces.find((f: any) => f.cylinder);
    const curved = noRead(ops, "view.normal_to", { target: wall.face });
    expect(curved.context).toMatchObject({ pointer: "/at", on_it: [{ normal: expect.any(Array) }] });
    const at = read(ops, "view.normal_to", { target: wall.face, at: [13.5, 10, 5] });
    vec(at.at, [13, 10, 5]);
    expectClose(at.off_target_mm, 0.5);
    vec(at.looks, [1, 0, 0]);
  });

  it("follows the design's frame, planes, sketches and axes, and says what looks no one way", () => {
    const { ops, plane, other } = shop();
    expect(read(ops, "view.normal_to", { target: { plane: "xz" } })).toMatchObject({ looks: [0, -1, 0], target: { ref: { plane: "XZ" } } });
    expect(read(ops, "view.normal_to", { target: { axis: "Z" } })).toMatchObject({ looks: [0, 0, -1], sided: false });
    expect(read(ops, "view.normal_to", { target: { plane, path: [other] }, distance: 50 })).toMatchObject({ at: [0, 100, 30], camera: { distance: 50 } });
    run(ops, "view.frame", { front: [0, 0, 1], top: [0, 1, 0] });
    expect(read(ops, "view.normal_to", { target: { plane: "XY" } })).toMatchObject({ up: [0, 1, 0], up_from: "the design's TOP" });
    expect(noRead(ops, "view.normal_to", { target: { body: "Lid" } }).context["pointer"]).toBe("/target");
    expect(noRead(ops, "view.normal_to", { target: { plane: "Abov" } }, "UnresolvedReference").context["candidates"]).toEqual(["Above"]);
    expect(noRead(ops, "view.normal_to", { target: { plane: "XY" }, up: [0, 0, 1] }).context["pointer"]).toBe("/up");
    expect(noRead(ops, "view.normal_to", { target: { plane, path: ["nowhere"] } }).context["pointer"]).toBe("/target/path");
    expect(noRead(ops, "view.normal_to", { target: { step: plane, role: "nothing" } }).context["pointer"]).toBe("/target");
  });
});

describe("saved views", () => {
  const camera = { eye: [20, -200, 5], target: [20, 0, 5] };

  it("know whether what they show is the same, has moved, has changed or is gone", () => {
    const { ops, block, other } = shop();
    const front = faceTo(ops, "Block", [0, -1, 0]);
    const saved = run(ops, "view.save", { name: "Front of it", camera, targets: [{ ...front, body: "Block (Bracket:2)" }] });
    expect(saved).toMatchObject({ view: "Front of it", replaced: false, camera: { yaw: 0, pitch: 0, distance: 200 }, targets: [{ kind: "face" }] });
    const now = () => read(ops, "view.list", { name: "Front of it" }).views[0];
    expect(now()).toMatchObject({ status: "current", saved_at_revision: saved.revision, intent: "view.save", targets: [{ status: "same" }] });
    // A name given to the body takes nothing away.
    must(ops.amend(block, { name: "Base" }, meta(ops, "another name")));
    expect(now()).toMatchObject({ status: "current", targets: [{ status: "same", ref: { body: "Base (Bracket:2)" } }] });
    // Its placement moves: the camera goes along.
    must(ops.occurrence.move({ occurrence: other, translate: [0, 50, 0] }, meta(ops, "on")));
    expect(now()).toMatchObject({ status: "moved", camera: { target: [20, 0, 5] }, targets: [{ status: "moved" }] });
    vec(now().camera_now.target, [20, 50, 5]);
    vec(looks(now().camera_now).back, [0, -1, 0]);
    must(ops.occurrence.move({ occurrence: other, axis: [0, 0, 1], angle: 90 }, meta(ops, "round")));
    const c = now();
    expect(c.status).toBe("moved");
    vec(looks(c.camera_now).back, [1, 0, 0]);
    must(ops.undo(meta(ops, "back")));
    must(ops.undo(meta(ops, "back")));
    expect(now().status).toBe("current");
    must(ops.amend(block, { length: 50 }, meta(ops, "longer")));
    expect(now()).toMatchObject({ status: "stale", targets: [{ status: "changed", what: expect.any(String) }] });
    expect(now().camera_now).toBeUndefined();
    must(ops.undo(meta(ops, "back")));
    run(ops, "timeline.delete", { features: [block], dependents: "delete" });
    expect(now()).toMatchObject({ status: "stale", targets: [{ status: "missing" }] });
  });

  it("say that a target changed though its area, its volume and its edges' number stay", () => {
    const ops = fresh(), block = run(ops, "solid.box", { center: [0, 0, 0], length: 10, width: 10, height: 10, name: "Block" }).feature, top = faceTo(ops, "Block", [0, 0, 1]);
    const at = { eye: [0, 0, 100], target: [0, 0, 5] };
    for (const [name, target] of [["Lid", top], ["Body", { body: "Block" }]] as const) run(ops, "view.save", { name, camera: { ...at, up: [0, 1, 0] }, targets: [target] });
    const now = () => read(ops, "view.list", {}).views.map((v: any) => v.targets[0].status);
    expect(now()).toEqual(["same", "same"]);
    must(ops.amend(block, { length: 20, width: 5 }, meta(ops, "another shape of the same area")));
    expect(now()).toEqual(["changed", "changed"]);
    must(ops.amend(block, { length: 10, width: 10, center: [3, 4, 5] }, meta(ops, "elsewhere")));
    expect(now()).toEqual(["moved", "moved"]);
    // Small ones as well.
    must(ops.amend(block, { length: 1, width: 2, height: 1, center: [0, 0, 0] }, meta(ops, "small")));
    for (const [name, target] of [["Lid", top], ["Body", { body: "Block" }]] as const) run(ops, "view.save", { name, camera: { ...at, up: [0, 1, 0] }, targets: [target], replace: true });
    must(ops.amend(block, { length: 2, width: 1 }, meta(ops, "the other way")));
    expect(now()).toEqual(["changed", "changed"]);
    run(ops, "view.delete", { name: " Lid " });
    expect(read(ops, "view.list", {}).views.map((v: any) => v.name)).toEqual(["Body"]);
  });

  it("keep to an edge that later features left standing, and say when one cut it in two or away", () => {
    const ops = fresh(), block = run(ops, "solid.box", { corner: [0, 0, 0], length: 40, width: 20, height: 10, name: "Block" }).feature;
    const edge = { step: block, role: "+y|+z" };
    expect(read(ops, "view.normal_to", { target: edge, side: "positive" }).target.kind).toBe("edge");
    run(ops, "view.save", { name: "Edge", camera: { eye: [20, 100, 10], target: [20, 20, 10] }, targets: [edge] });
    const now = () => read(ops, "view.list", { name: "Edge" }).views[0];
    run(ops, "solid.hole", { position: [30, 10, 10], direction: [0, 0, -1], diameter: 6 });
    expect(now()).toMatchObject({ status: "current", targets: [{ status: "same" }] });
    // Moved with its body, it is still that edge.
    run(ops, "solid.move", { bodies: ["Block"], translate: [0, 0, 5] });
    expect(now().targets[0]).toMatchObject({ status: "moved" });
    // One end cut off: shorter, so another shape.
    run(ops, "solid.box", { corner: [-1, 15, 10], length: 6, width: 10, height: 10, operation: "cut", targets: ["Block"] });
    expect(now()).toMatchObject({ status: "stale", targets: [{ status: "changed" }] });
    // Its middle cut out.
    run(ops, "solid.box", { corner: [15, 15, 10], length: 10, width: 10, height: 10, operation: "cut", targets: ["Block"] });
    expect(now()).toMatchObject({ status: "stale", targets: [{ status: "missing" }] });
    expect(noRead(ops, "view.normal_to", { target: { ...edge, body: "Block" }, side: "positive" }).what).toMatch(/edge/);
  });

  it("are saved over only when asked, undone, reopened and deleted", () => {
    const { ops } = shop();
    run(ops, "view.save", { name: "A", camera, targets: [{ body: "Lid" }, { occurrence: [ops.getState().occurrences![0]!.id] }, { plane: "XY" }] });
    expect(read(ops, "view.list").views[0]).toMatchObject({ status: "current", targets: [{ kind: "body" }, { kind: "occurrence" }, { kind: "plane" }] });
    expect(no(ops, "view.save", { name: "A", camera }).context["pointer"]).toBe("/replace");
    run(ops, "view.save", { name: "B", camera });
    expect(run(ops, "view.save", { name: "A", camera: { target: [0, 0, 0], yaw: 45, pitch: 10, distance: 50, fov: 20 }, replace: true })).toMatchObject({ replaced: true });
    const list = read(ops, "view.list");
    expect(list.views.map((v: any) => [v.name, v.status])).toEqual([["B", "untied"], ["A", "untied"]]);
    expect(read(reopened(ops), "view.list").views).toEqual(list.views);
    must(ops.undo(meta(ops, "back")));
    expect(read(ops, "view.list").views.map((v: any) => [v.name, v.status])).toEqual([["A", "current"], ["B", "untied"]]);
    expect(run(ops, "view.delete", { name: "B" })).toMatchObject({ deleted: "B", left: ["A"] });
    expect(no(ops, "view.delete", { name: "B" }).context["candidates"]).toEqual(["A"]);
    expect(noRead(ops, "view.list", { name: "B" }).context["candidates"]).toEqual(["A"]);
  });

  it("refuse a standard view's name, a camera that looks nowhere, a stale revision and a target that is not there", () => {
    const { ops } = shop();
    const before = asIs(ops), revision = ops.revision;
    expect(no(ops, "view.save", { name: "ISO", camera }).context["pointer"]).toBe("/name");
    expect(no(ops, "view.save", { name: "X", camera: { eye: [0, 0, 0], target: [0, 0, 0] } }).context["pointer"]).toBe("/camera/eye");
    expect(no(ops, "view.save", { name: "X", camera: { target: [0, 0, 0], yaw: 0, pitch: 0, distance: 0 } }).context["pointer"]).toBe("/camera/distance");
    expect(no(ops, "view.save", { name: "X", camera, targets: [{ body: "Lid" }, { body: "Nobody" }] }, "UnresolvedReference").context["pointer"]).toBe("/targets/1/body");
    expect(asIs(ops)).toBe(before);
    run(ops, "solid.box", { corner: [0, 0, 60], length: 1, width: 1, height: 1, name: "New" });
    refused(ops.execute("view.save", { name: "X", camera }, { intent: "late", expected_revision: revision, operationId: "late" }), "Conflict");
  });
});

describe("view.status_details", () => {
  it("keeps what the continuity checks said, and says whether it still holds", () => {
    const { ops, block, other } = shop();
    expect(read(ops, "view.status_details")).toMatchObject({ kept: 0, evaluations: [] });
    const before = JSON.stringify([ops.entries(), ops.revision]);
    const first = read(ops, "inspect.continuity", { body: "Block (Bracket:2)" });
    const edge = read(ops, "model.edges", { body: "Lid" }).edges[0].edge;
    const second = read(ops, "inspect.continuity", { edges: [edge], samples: 9 });
    expect(JSON.stringify([ops.entries(), ops.revision])).toBe(before);
    const all = read(ops, "view.status_details");
    expect(all.evaluations.map((e: any) => [e.evaluation, e.status])).toEqual([[second.evaluation, "applies"], [first.evaluation, "applies"]]);
    expect(all.evaluations[0]).toMatchObject({ samples: 9, params: { samples: 9 }, bodies: [{ body: "Lid", coverage: "the edges named", summary: { edges: 1, sharp: 1 } }] });
    expect(all.evaluations[1].bodies[0]).toMatchObject({ body: "Block (Bracket:2)", status: "same", coverage: "every edge", summary: { edges: first.summary.edges, sharp: first.summary.sharp, skipped: first.summary.skipped } });
    must(ops.occurrence.move({ occurrence: other, translate: [0, 50, 0] }, meta(ops, "on")));
    const moved = read(ops, "view.status_details", { evaluation: first.evaluation }).evaluations[0];
    expect(moved).toMatchObject({ status: "applies", bodies: [{ status: "moved" }] });
    expect(moved.edges).toHaveLength(first.summary.sharp);
    expect(read(ops, "view.status_details", { evaluation: first.evaluation, only: ["smooth"] }).evaluations[0].edges).toEqual([]);
    must(ops.amend(block, { height: 12 }, meta(ops, "higher")));
    expect(read(ops, "view.status_details").evaluations.map((e: any) => e.status)).toEqual(["applies", "outdated"]);
    must(ops.undo(meta(ops, "back")));
    expect(read(ops, "view.status_details", { body: "Block (Bracket:2)" }).evaluations).toMatchObject([{ status: "applies" }]);
    run(ops, "timeline.delete", { features: [block], dependents: "delete" });
    expect(read(ops, "view.status_details", { evaluation: first.evaluation }).evaluations[0]).toMatchObject({ status: "outdated", bodies: [{ status: "gone" }] });
    // A trial's checks are of a copy, and are not kept.
    read(ops, "timeline.roll_to", { position: 1, read: { id: "inspect.continuity" } });
    expect(read(ops, "view.status_details").kept).toBe(2);
    expect(noRead(ops, "view.status_details", { evaluation: "continuity-99" }).context["candidates"]).toHaveLength(2);
    // The same check of the same shapes is the evaluation there is; others push the oldest out.
    for (let k = 0; k < 3; k++) expect(read(ops, "inspect.continuity", { edges: [edge], samples: 3 }).evaluation).toBe("continuity-3");
    for (let k = 0; k < 33; k++) read(ops, "inspect.continuity", { edges: [edge], samples: 4 + k });
    expect(read(ops, "view.status_details")).toMatchObject({ kept: 32 });
  });
});
